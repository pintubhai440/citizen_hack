import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  extractSopFromDocument,
  probeServiceHealth,
  runLogAnalyzerAgent,
  runRemediationAgent,
  runSopRetrievalAgent,
} from './server/agents.ts';
import {
  appendAuditLog,
  createTicket,
  findActiveTicketBySignature,
  generateNextTicketNumber,
  getAuditLogs,
  getServiceById,
  getServices,
  getSops,
  getTicketById,
  getTickets,
  getUsageSummary,
  insertSop,
  resetDemoWorkspace,
  updateService,
  updateTicket,
} from './server/db.ts';
import {
  executeSandboxRecovery,
  getSandboxOpsToken,
  getSandboxServiceHealth,
  getSandboxSnapshot,
  injectSandboxRuntimeFault,
  isSandboxAutoHealEnabled,
  processSandboxCheckout,
  recordSandboxRequestLog,
  resetSandboxState,
  setSandboxAutoHeal,
} from './server/sandboxProduct.ts';
import { FAULT_SCENARIOS } from './server/seed.ts';
import type { IncidentTicket, SopRunbook } from './src/types.ts';

const activeBackgroundPipelines = new Set<string>();

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/api/bootstrap', async (_req, res) => {
    try {
      const [services, tickets, sops, auditLogs, usage] = await Promise.all([
        getServices(),
        getTickets(50),
        getSops(),
        getAuditLogs(100),
        getUsageSummary(),
      ]);
      res.json({
        services,
        tickets,
        sops,
        auditLogs,
        usage,
        presets: FAULT_SCENARIOS,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load workspace state',
      });
    }
  });

  app.get('/api/services', async (_req, res) => {
    try {
      const services = await getServices();
      res.json({ services });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load services' });
    }
  });

  app.get('/api/services/:id/probe', async (req, res) => {
    try {
      const probe = await probeServiceHealth(req.params.id);
      res.status(probe.httpStatus).json(probe);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Health probe failed' });
    }
  });

  async function ingestAlertAndCreateOrDeduplicate(input: {
    serviceId: string;
    faultCode: string;
    faultSummary: string;
    rawLogs: string;
    severity?: string;
    source: string;
  }): Promise<{ ticket: IncidentTicket; deduplicated: boolean }> {
    const svc = await getServiceById(input.serviceId);
    if (!svc) {
      throw new Error(`Unknown service ID: ${input.serviceId}`);
    }

    const isCritical =
      input.faultCode.includes('504') ||
      input.faultCode.includes('DEADLOCK') ||
      input.faultCode.includes('JWT');

    await updateService(svc.id, {
      status: isCritical ? 'down' : 'degraded',
      latency_ms: isCritical ? 5012 : 1840,
      error_rate: isCritical ? 98.4 : 42.5,
      active_fault_code: input.faultCode,
      active_fault_summary: input.faultSummary,
      last_checked_at: new Date().toISOString(),
    });

    const existing = await findActiveTicketBySignature(svc.id, input.faultCode);
    if (existing) {
      const nextCount = (existing.duplicate_count || 1) + 1;
      const updated = await updateTicket(existing.id, {
        duplicate_count: nextCount,
        raw_logs: `${existing.raw_logs}\n${input.rawLogs.split('\n')[0] || ''}`.trim(),
      });
      await appendAuditLog({
        ticket_id: existing.id,
        actor: 'Alert Deduplicator',
        action_type: 'ALERT_DEDUPLICATED',
        summary: `Correlated duplicate ${input.faultCode} alert into ${existing.ticket_number} (${nextCount} alerts suppressed).`,
        metadata: { source: input.source, duplicateCount: nextCount },
      });
      return { ticket: updated ?? existing, deduplicated: true };
    }

    const now = new Date();
    const slaDeadline = new Date(now.getTime() + svc.sla_minutes * 60_000).toISOString();
    const ticketNumber = await generateNextTicketNumber();

    const newTicket: IncidentTicket = {
      id: `tkt-${crypto.randomUUID().slice(0, 8)}`,
      ticket_number: ticketNumber,
      service_id: svc.id,
      service_name: svc.name,
      status: 'OPEN',
      severity: input.severity || (isCritical ? 'P1_CRITICAL' : 'P2_HIGH'),
      error_signature: input.faultCode,
      duplicate_count: 1,
      raw_logs: input.rawLogs,
      sla_minutes: svc.sla_minutes,
      sla_deadline_at: slaDeadline,
      resolution_seconds: null,
      resolution_mode: null,
      downtime_cost_per_min: svc.downtime_cost_per_min,
      agent1_diagnosis: null,
      agent2_sop_match: null,
      agent3_remediation: null,
      health_probe: null,
      created_at: now.toISOString(),
      resolved_at: null,
    };

    const created = await createTicket(newTicket);
    await appendAuditLog({
      ticket_id: created.id,
      actor: input.source,
      action_type: 'INCIDENT_INGESTED',
      summary: `Opened ${created.ticket_number} for ${svc.name} (${input.faultCode}). SLA target: ${svc.sla_minutes}m.`,
      metadata: { serviceId: svc.id, faultCode: input.faultCode },
    });

    return { ticket: created, deduplicated: false };
  }

  async function runAutoTriagePipelineInBackground(ticketId: string): Promise<void> {
    if (activeBackgroundPipelines.has(ticketId)) return;
    activeBackgroundPipelines.add(ticketId);
    try {
      const ticket = await getTicketById(ticketId);
      if (!ticket || ticket.status !== 'OPEN') return;

      const diagnosis = await runLogAnalyzerAgent(ticket);
      const [t1] = await Promise.all([
        updateTicket(ticket.id, {
          status: 'ANALYZING',
          severity: diagnosis.severity,
          agent1_diagnosis: diagnosis,
        }),
        appendAuditLog({
          ticket_id: ticket.id,
          actor: 'Agent 1 (Log Analyzer)',
          action_type: 'ROOT_CAUSE_DIAGNOSED',
          summary: `Diagnosed ${diagnosis.errorCategory} (${diagnosis.confidence}% confidence): ${diagnosis.rootCause}`,
          metadata: { durationMs: diagnosis.durationMs, severity: diagnosis.severity, autoSdk: true },
        }),
      ]);

      const sopMatch = await runSopRetrievalAgent(t1 ?? ticket, diagnosis);
      const [t2] = await Promise.all([
        updateTicket(ticket.id, {
          status: 'SOP_RETRIEVED',
          agent2_sop_match: sopMatch,
        }),
        appendAuditLog({
          ticket_id: ticket.id,
          actor: 'Agent 2 (SOP RAG)',
          action_type: sopMatch.matched ? 'SOP_MATCHED' : 'NO_SOP_MATCH',
          summary: sopMatch.matched
            ? `Cited ${sopMatch.sopCode} Page ${sopMatch.pageNumber} (${sopMatch.sectionRef}) · Policy: ${sopMatch.riskPolicy}`
            : 'No matching SOP runbook found; flagged for human L2 escalation.',
          metadata: {
            sopCode: sopMatch.sopCode,
            pageNumber: sopMatch.pageNumber,
            riskPolicy: sopMatch.riskPolicy,
            durationMs: sopMatch.durationMs,
            autoSdk: true,
          },
        }),
      ]);

      const { remediation, healthProbe } = await runRemediationAgent(
        t2 ?? ticket,
        diagnosis,
        sopMatch
      );

      let nextStatus: IncidentTicket['status'] = 'RESOLVED';
      let resolutionMode: IncidentTicket['resolution_mode'] = 'AUTO_HEALED';
      let resolvedAt: string | null = new Date().toISOString();
      let resolutionSeconds: number | null = Number(
        ((Date.now() - new Date(ticket.created_at).getTime()) / 1000).toFixed(2)
      );

      if (remediation.executionStatus === 'AWAITING_HITL_APPROVAL') {
        nextStatus = 'PENDING_APPROVAL';
        resolutionMode = null;
        resolvedAt = null;
        resolutionSeconds = null;
      } else if (remediation.executionStatus === 'ESCALATED_NO_SOP') {
        nextStatus = 'ESCALATED';
        resolutionMode = 'MANUAL_ESCALATED';
      }

      await Promise.all([
        updateTicket(ticket.id, {
          status: nextStatus,
          agent3_remediation: remediation,
          health_probe: healthProbe,
          resolution_mode: resolutionMode,
          resolved_at: resolvedAt,
          resolution_seconds: resolutionSeconds,
        }),
        appendAuditLog({
          ticket_id: ticket.id,
          actor: 'Agent 3 (Remediation)',
          action_type: remediation.executionStatus,
          summary: remediation.commandSummary,
          metadata: {
            healthVerified: healthProbe?.verifiedHealthy ?? false,
            resolutionSeconds,
            autoSdk: true,
          },
        }),
      ]);
    } catch (err) {
      await appendAuditLog({
        ticket_id: ticketId,
        actor: 'Auto-Triage Runner',
        action_type: 'PIPELINE_ERROR',
        summary: err instanceof Error ? err.message : 'Background triage pipeline error',
      });
    } finally {
      activeBackgroundPipelines.delete(ticketId);
    }
  }

  // Trigger a preset fault or custom fault on a live microservice
  app.post('/api/services/:id/fault', async (req, res) => {
    try {
      const serviceId = req.params.id;
      const body = req.body as {
        presetId?: string;
        faultCode?: string;
        summary?: string;
        rawLogs?: string;
      };

      const preset =
        FAULT_SCENARIOS.find((p) => p.id === body.presetId) ||
        FAULT_SCENARIOS.find((p) => p.serviceId === serviceId);

      const faultCode = body.faultCode?.trim() || preset?.faultCode || 'ERR_CUSTOM_FAULT';
      const faultSummary =
        body.summary?.trim() || preset?.summary || 'Custom simulated service anomaly.';
      const rawLogs = body.rawLogs?.trim() || preset?.rawLogs || 'ERROR [service] Unexpected fault';

      // Break the actual live sandbox runtime resource so /shop reflects the real failure too
      injectSandboxRuntimeFault(serviceId, faultCode);

      const result = await ingestAlertAndCreateOrDeduplicate({
        serviceId,
        faultCode,
        faultSummary,
        rawLogs,
        source: 'Fault Simulator',
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to trigger fault' });
    }
  });

  // External webhook / custom log ingestion endpoint
  app.post('/api/alerts/ingest', async (req, res) => {
    try {
      const body = req.body as {
        serviceId?: string;
        faultCode?: string;
        summary?: string;
        rawLogs?: string;
        severity?: string;
        autoRun?: boolean;
      };

      if (!body.serviceId || !body.rawLogs?.trim()) {
        res.status(400).json({ error: 'serviceId and rawLogs are required.' });
        return;
      }

      const result = await ingestAlertAndCreateOrDeduplicate({
        serviceId: body.serviceId,
        faultCode: body.faultCode?.trim() || 'ERR_WEBHOOK_ALERT',
        faultSummary: body.summary?.trim() || 'External monitoring webhook alert',
        rawLogs: body.rawLogs.trim(),
        severity: body.severity,
        source: 'Webhook Alert',
      });

      if (body.autoRun && !result.deduplicated) {
        void runAutoTriagePipelineInBackground(result.ticket.id);
      }

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook ingest failed' });
    }
  });

  // ============================================================
  // LIVE TARGET COMMERCE SANDBOX (/shop) & PROTECTED OPS ROUTES
  // ============================================================

  app.get('/api/sandbox/state', (_req, res) => {
    res.json(getSandboxSnapshot());
  });

  app.get('/api/sandbox/health', (req, res) => {
    const serviceId = String(req.query.serviceId || 'svc-checkout-gw');
    const health = getSandboxServiceHealth(serviceId);
    res.status(health.httpStatus).json(health);
  });

  app.post('/api/sandbox/auto-heal', (req, res) => {
    const enabled = Boolean((req.body as { enabled?: boolean })?.enabled);
    setSandboxAutoHeal(enabled);
    res.json({ autoHealEnabled: isSandboxAutoHealEnabled() });
  });

  // Break a real runtime resource inside the Sandbox Storefront (without pre-creating a ticket,
  // OR optionally triggering immediate alert—leaving ticket creation to real customer traffic!)
  app.post('/api/sandbox/fault', async (req, res) => {
    try {
      const body = req.body as { serviceId?: string; faultCode?: string };
      const serviceId = body.serviceId || 'svc-checkout-gw';
      const injected = injectSandboxRuntimeFault(serviceId, body.faultCode);
      const isCritical = injected.httpStatus === 504 || injected.httpStatus === 423 || injected.httpStatus === 401;

      await updateService(serviceId, {
        status: isCritical ? 'down' : 'degraded',
        latency_ms: isCritical ? 5012 : 1840,
        error_rate: isCritical ? 98.4 : 42.5,
        active_fault_code: injected.faultCode,
        active_fault_summary: injected.faultSummary,
        last_checked_at: new Date().toISOString(),
      });

      recordSandboxRequestLog({
        method: 'POST',
        path: '/api/sandbox/fault',
        httpStatus: injected.httpStatus,
        serviceId,
        faultCode: injected.faultCode,
        latencyMs: 3,
        message: injected.faultSummary,
        autoTriggeredTicket: false,
      });

      res.status(200).json({ ok: true, ...injected, snapshot: getSandboxSnapshot() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inject sandbox fault' });
    }
  });

  // Live Customer Checkout API wrapped with ShiftLeft SDK Auto-Error Middleware
  app.post('/api/sandbox/checkout', async (req, res) => {
    const body = req.body as {
      customerName?: string;
      customerEmail?: string;
      items?: Array<{ productId: string; quantity: number }>;
    };

    const customerName = body.customerName?.trim() || 'Guest Shopper';
    const customerEmail = body.customerEmail?.trim() || 'shopper@nordiccommerce.dev';
    const items = Array.isArray(body.items) && body.items.length > 0
      ? body.items
      : [{ productId: 'prod-kbd-65', quantity: 1 }];

    const result = processSandboxCheckout({ customerName, customerEmail, items });

    if (result.ok) {
      recordSandboxRequestLog({
        method: 'POST',
        path: '/api/sandbox/checkout',
        httpStatus: 201,
        serviceId: 'svc-checkout-gw',
        faultCode: null,
        latencyMs: result.order.latencyMs,
        message: `Order ${result.order.orderNumber} confirmed ($${result.order.totalUsd})`,
        autoTriggeredTicket: false,
      });
      res.status(201).json({ ok: true, order: result.order, snapshot: getSandboxSnapshot() });
      return;
    }

    // ShiftLeft SDK Middleware intercepts the real HTTP failure automatically!
    let createdTicketNumber: string | null = null;
    let ticketId: string | null = null;
    let autoHealDispatched = false;

    if (result.httpStatus >= 401) {
      try {
        const ingested = await ingestAlertAndCreateOrDeduplicate({
          serviceId: result.serviceId,
          faultCode: result.faultCode,
          faultSummary: result.faultSummary,
          rawLogs: result.rawLogs,
          source: 'ShiftLeft SDK Middleware',
        });
        createdTicketNumber = ingested.ticket.ticket_number;
        ticketId = ingested.ticket.id;

        if (isSandboxAutoHealEnabled() && !ingested.deduplicated) {
          autoHealDispatched = true;
          void runAutoTriagePipelineInBackground(ingested.ticket.id);
        }
      } catch {
        // Storefront still returns the genuine failure response
      }
    }

    recordSandboxRequestLog({
      method: 'POST',
      path: '/api/sandbox/checkout',
      httpStatus: result.httpStatus,
      serviceId: result.serviceId,
      faultCode: result.faultCode,
      latencyMs: result.latencyMs,
      message: result.faultSummary,
      autoTriggeredTicket: Boolean(createdTicketNumber),
    });

    res.status(result.httpStatus).json({
      ok: false,
      httpStatus: result.httpStatus,
      serviceId: result.serviceId,
      faultCode: result.faultCode,
      error: result.faultSummary,
      sdkIntercepted: true,
      ticketNumber: createdTicketNumber,
      ticketId,
      autoHealDispatched,
      snapshot: getSandboxSnapshot(),
    });
  });

  // Protected Ops Endpoint — ONLY callable by Agent 3 with server-side SANDBOX_OPS_SECRET
  app.post('/api/sandbox/recover', (req, res) => {
    const provided = req.header('x-shiftleft-ops-token') || '';
    const expected = getSandboxOpsToken();
    const providedBuf = Buffer.from(provided);
    const expectedBuf = Buffer.from(expected);

    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      res.status(403).json({ error: 'Unauthorized: valid x-shiftleft-ops-token required.' });
      return;
    }

    const body = req.body as { serviceId?: string; actionId?: string };
    if (!body.serviceId || !body.actionId) {
      res.status(400).json({ error: 'serviceId and actionId are required.' });
      return;
    }

    const recovery = executeSandboxRecovery(body.serviceId, body.actionId);
    recordSandboxRequestLog({
      method: 'POST',
      path: '/api/sandbox/recover',
      httpStatus: recovery.ok ? 200 : 400,
      serviceId: body.serviceId,
      faultCode: null,
      latencyMs: recovery.restoredLatencyMs,
      message: recovery.effect,
      autoTriggeredTicket: false,
    });
    res.status(recovery.ok ? 200 : 400).json(recovery);
  });

  // Clear stuck test tickets & restore clean healthy baseline for live hackathon pitches
  app.post('/api/demo/reset', async (_req, res) => {
    try {
      resetSandboxState();
      await resetDemoWorkspace();
      res.json({ ok: true, message: 'Workspace reset to healthy baseline (SOPs & API usage preserved).' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Demo reset failed' });
    }
  });

  // Agent 1: Log Analyzer
  app.post('/api/tickets/:id/analyze', async (req, res) => {
    try {
      const ticket = await getTicketById(req.params.id);
      if (!ticket) {
        res.status(404).json({ error: 'Ticket not found' });
        return;
      }

      const diagnosis = await runLogAnalyzerAgent(ticket);
      const [updated] = await Promise.all([
        updateTicket(ticket.id, {
          status: 'ANALYZING',
          severity: diagnosis.severity,
          agent1_diagnosis: diagnosis,
        }),
        appendAuditLog({
          ticket_id: ticket.id,
          actor: 'Agent 1 (Log Analyzer)',
          action_type: 'ROOT_CAUSE_DIAGNOSED',
          summary: `Diagnosed ${diagnosis.errorCategory} (${diagnosis.confidence}% confidence): ${diagnosis.rootCause}`,
          metadata: { durationMs: diagnosis.durationMs, severity: diagnosis.severity },
        }),
      ]);

      res.json({ ticket: updated, diagnosis });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Agent 1 failed' });
    }
  });

  // Agent 2: SOP Retrieval (RAG)
  app.post('/api/tickets/:id/retrieve-sop', async (req, res) => {
    try {
      const ticket = await getTicketById(req.params.id);
      if (!ticket) {
        res.status(404).json({ error: 'Ticket not found' });
        return;
      }
      if (!ticket.agent1_diagnosis) {
        res.status(400).json({ error: 'Run Agent 1 Log Analyzer first.' });
        return;
      }

      const sopMatch = await runSopRetrievalAgent(ticket, ticket.agent1_diagnosis);
      const [updated] = await Promise.all([
        updateTicket(ticket.id, {
          status: 'SOP_RETRIEVED',
          agent2_sop_match: sopMatch,
        }),
        appendAuditLog({
          ticket_id: ticket.id,
          actor: 'Agent 2 (SOP RAG)',
          action_type: sopMatch.matched ? 'SOP_MATCHED' : 'NO_SOP_MATCH',
          summary: sopMatch.matched
            ? `Cited ${sopMatch.sopCode} Page ${sopMatch.pageNumber} (${sopMatch.sectionRef}) · Policy: ${sopMatch.riskPolicy}`
            : 'No matching SOP runbook found; flagged for human L2 escalation.',
          metadata: {
            sopCode: sopMatch.sopCode,
            pageNumber: sopMatch.pageNumber,
            riskPolicy: sopMatch.riskPolicy,
            durationMs: sopMatch.durationMs,
          },
        }),
      ]);

      res.json({ ticket: updated, sopMatch });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Agent 2 failed' });
    }
  });

  // Agent 3: Constrained Auto-Remediation (or HITL Queue)
  app.post('/api/tickets/:id/remediate', async (req, res) => {
    try {
      const ticket = await getTicketById(req.params.id);
      if (!ticket) {
        res.status(404).json({ error: 'Ticket not found' });
        return;
      }
      if (!ticket.agent1_diagnosis || !ticket.agent2_sop_match) {
        res.status(400).json({ error: 'Agents 1 and 2 must complete before remediation.' });
        return;
      }

      const { remediation, healthProbe } = await runRemediationAgent(
        ticket,
        ticket.agent1_diagnosis,
        ticket.agent2_sop_match
      );

      let nextStatus: IncidentTicket['status'] = 'RESOLVED';
      let resolutionMode: IncidentTicket['resolution_mode'] = 'AUTO_HEALED';
      let resolvedAt: string | null = new Date().toISOString();
      let resolutionSeconds: number | null = Number(
        ((Date.now() - new Date(ticket.created_at).getTime()) / 1000).toFixed(2)
      );

      if (remediation.executionStatus === 'AWAITING_HITL_APPROVAL') {
        nextStatus = 'PENDING_APPROVAL';
        resolutionMode = null;
        resolvedAt = null;
        resolutionSeconds = null;
      } else if (remediation.executionStatus === 'ESCALATED_NO_SOP') {
        nextStatus = 'ESCALATED';
        resolutionMode = 'MANUAL_ESCALATED';
      }

      const updated = await updateTicket(ticket.id, {
        status: nextStatus,
        agent3_remediation: remediation,
        health_probe: healthProbe,
        resolution_mode: resolutionMode,
        resolved_at: resolvedAt,
        resolution_seconds: resolutionSeconds,
      });

      await appendAuditLog({
        ticket_id: ticket.id,
        actor: 'Agent 3 (Remediation)',
        action_type: remediation.executionStatus,
        summary: remediation.commandSummary,
        metadata: {
          healthVerified: healthProbe?.verifiedHealthy ?? false,
          resolutionSeconds,
        },
      });

      res.json({ ticket: updated, remediation, healthProbe });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Agent 3 failed' });
    }
  });

  // 1-Click HITL Approval for Risky Remediation
  app.post('/api/tickets/:id/approve', async (req, res) => {
    try {
      const ticket = await getTicketById(req.params.id);
      if (!ticket) {
        res.status(404).json({ error: 'Ticket not found' });
        return;
      }
      if (ticket.status !== 'PENDING_APPROVAL' || !ticket.agent1_diagnosis || !ticket.agent2_sop_match) {
        res.status(400).json({ error: 'Ticket is not awaiting approval.' });
        return;
      }

      const approver =
        (req.body as { engineerName?: string })?.engineerName?.trim() || 'On-Call SRE Lead';

      await appendAuditLog({
        ticket_id: ticket.id,
        actor: approver,
        action_type: 'HITL_APPROVED',
        summary: `Engineer approved ${ticket.agent2_sop_match.recommendedActionId} per ${ticket.agent2_sop_match.sopCode}.`,
      });

      const { remediation, healthProbe } = await runRemediationAgent(
        ticket,
        ticket.agent1_diagnosis,
        ticket.agent2_sop_match,
        { approvedBy: approver }
      );

      const resolutionSeconds = Number(
        ((Date.now() - new Date(ticket.created_at).getTime()) / 1000).toFixed(2)
      );

      const updated = await updateTicket(ticket.id, {
        status: 'RESOLVED',
        agent3_remediation: remediation,
        health_probe: healthProbe,
        resolution_mode: 'HITL_APPROVED',
        resolved_at: new Date().toISOString(),
        resolution_seconds: resolutionSeconds,
      });

      await appendAuditLog({
        ticket_id: ticket.id,
        actor: 'Agent 3 (Remediation)',
        action_type: 'HITL_EXECUTED_AND_VERIFIED',
        summary: `${remediation.commandSummary} Probe HTTP ${healthProbe?.httpStatus ?? 200}.`,
        metadata: { approvedBy: approver, resolutionSeconds },
      });

      res.json({ ticket: updated, remediation, healthProbe });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Approval execution failed' });
    }
  });

  app.post('/api/tickets/:id/reject', async (req, res) => {
    try {
      const ticket = await getTicketById(req.params.id);
      if (!ticket) {
        res.status(404).json({ error: 'Ticket not found' });
        return;
      }

      const updated = await updateTicket(ticket.id, {
        status: 'ESCALATED',
        resolution_mode: 'MANUAL_ESCALATED',
        resolved_at: new Date().toISOString(),
        resolution_seconds: Number(
          ((Date.now() - new Date(ticket.created_at).getTime()) / 1000).toFixed(2)
        ),
        agent3_remediation: {
          actionId: ticket.agent2_sop_match?.recommendedActionId || 'escalate_l2',
          commandSummary: 'Automated action rejected by engineer; escalated to L3 Incident Bridge.',
          executionStatus: 'REJECTED_ESCALATED',
          toolCallTrace: [],
          engineerSummary: 'Human-in-the-Loop governance rejected execution and handed off to L3.',
          durationMs: 0,
        },
      });

      await appendAuditLog({
        ticket_id: ticket.id,
        actor: 'On-Call SRE Lead',
        action_type: 'HITL_REJECTED_ESCALATED',
        summary: `Rejected automated remediation for ${ticket.ticket_number}; escalated to L3.`,
      });

      res.json({ ticket: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Rejection failed' });
    }
  });

  // SOP Runbooks (List, Manual Create, PDF/Text Upload)
  app.get('/api/sops', async (_req, res) => {
    try {
      const sops = await getSops();
      res.json({ sops });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load SOPs' });
    }
  });

  app.post('/api/sops', async (req, res) => {
    try {
      const body = req.body as Partial<SopRunbook>;
      if (!body.sop_code?.trim() || !body.title?.trim() || !body.symptoms?.trim()) {
        res.status(400).json({ error: 'sop_code, title, and symptoms are required.' });
        return;
      }

      const newSop: SopRunbook = {
        id: `sop-${crypto.randomUUID().slice(0, 8)}`,
        sop_code: body.sop_code.trim(),
        title: body.title.trim(),
        category: body.category?.trim() || 'Commerce Ops',
        page_number: Number(body.page_number) || 1,
        section_ref: body.section_ref?.trim() || 'Section 1.1',
        risk_policy: body.risk_policy === 'SAFE' ? 'SAFE' : 'RISKY',
        recommended_action_id: body.recommended_action_id?.trim() || 'escalate_l2',
        symptoms: body.symptoms.trim(),
        approved_steps: Array.isArray(body.approved_steps)
          ? body.approved_steps.filter(Boolean)
          : [],
        blast_radius: body.blast_radius?.trim() || 'Limited to target service.',
        rollback_plan: body.rollback_plan?.trim() || 'Escalate to L2 SRE.',
        source_filename: 'Manual Runbook Entry',
        created_at: new Date().toISOString(),
      };

      const saved = await insertSop(newSop);
      await appendAuditLog({
        ticket_id: null,
        actor: 'Operations Admin',
        action_type: 'SOP_CREATED',
        summary: `Added SOP ${saved.sop_code} (Page ${saved.page_number}) — Policy: ${saved.risk_policy}`,
      });
      res.status(201).json({ sop: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to add SOP' });
    }
  });

  app.post('/api/sops/upload', async (req, res) => {
    try {
      const body = req.body as {
        filename?: string;
        mimeType?: string;
        base64Data?: string;
        textContent?: string;
      };
      if (!body.filename || (!body.base64Data && !body.textContent)) {
        res.status(400).json({ error: 'Uploaded file content is required.' });
        return;
      }

      const extracted = await extractSopFromDocument({
        filename: body.filename,
        mimeType: body.mimeType || 'text/plain',
        base64Data: body.base64Data,
        textContent: body.textContent,
      });

      const saved = await insertSop(extracted);
      await appendAuditLog({
        ticket_id: null,
        actor: 'SOP Ingestion Parser',
        action_type: 'SOP_DOCUMENT_INGESTED',
        summary: `Ingested ${body.filename} -> ${saved.sop_code} (Page ${saved.page_number})`,
      });
      res.status(201).json({ sop: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'SOP extraction failed' });
    }
  });

  app.get('/api/audit-logs', async (_req, res) => {
    try {
      const auditLogs = await getAuditLogs(100);
      res.json({ auditLogs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load audit logs' });
    }
  });

  app.get('/api/usage', async (_req, res) => {
    try {
      const usage = await getUsageSummary();
      res.json({ usage });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load usage' });
    }
  });

  app.get('/api/schema-sql', (_req, res) => {
    try {
      const sqlPath = path.resolve(process.cwd(), 'supabase_schema.sql');
      const sql = fs.existsSync(sqlPath) ? fs.readFileSync(sqlPath, 'utf-8') : '';
      res.json({ sql });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read schema SQL' });
    }
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ShiftLeft AIOps server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
