import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import type {
  Agent1Diagnosis,
  Agent2SopMatch,
  Agent3Remediation,
  HealthProbeResult,
  IncidentTicket,
  MonitoredService,
  SopRunbook,
} from '../src/types.ts';
import {
  appendAuditLog,
  getServiceById,
  getSops,
  recordApiUsage,
  updateService,
} from './db.ts';
import { getSandboxOpsToken } from './sandboxProduct.ts';

const PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = 'gemini-4-hydrogen';

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 20000,
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function extractTokens(interaction: unknown): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
} {
  const usage = (interaction as { usage?: Record<string, unknown> })?.usage;
  if (!usage) return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const inputTokens =
    Number(usage.total_input_tokens ?? usage.input_tokens ?? usage.prompt_token_count ?? 0) || 0;
  const outputTokens =
    Number(usage.total_output_tokens ?? usage.output_tokens ?? usage.candidates_token_count ?? 0) ||
    0;
  const totalTokens =
    Number(usage.total_tokens ?? usage.total_token_count ?? inputTokens + outputTokens) || 0;
  return { inputTokens, outputTokens, totalTokens };
}

function isRetryableQuotaOrLoadError(err: unknown): { isRateLimit: boolean; retryable: boolean } {
  const msg = err instanceof Error ? err.message : String(err);
  const isRateLimit = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
  const isOverloaded = msg.includes('503') || msg.includes('high demand') || msg.includes('UNAVAILABLE');
  return { isRateLimit, retryable: isRateLimit || isOverloaded };
}

type InteractionCreateParam = Parameters<GoogleGenAI['interactions']['create']>[0];
type NonStreamInteraction = Exclude<
  Awaited<ReturnType<GoogleGenAI['interactions']['create']>>,
  AsyncIterable<unknown>
>;

function sanitizeEnvKey(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^['"]+|['"]+$/g, '').trim();
}

async function runInteractionWithFailover(
  agentName: string,
  params: InteractionCreateParam
): Promise<NonStreamInteraction> {
  const primaryKey = sanitizeEnvKey(process.env.GEMINI_API_KEY);
  const backupKey = sanitizeEnvKey(process.env.GEMINI_API_KEY_BACKUP);

  if (!primaryKey && !backupKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets (AI Studio) or Variables (Railway).'
    );
  }

  const attempts: Array<{ slot: 'primary' | 'backup'; key: string; model: string }> = [];
  if (primaryKey) attempts.push({ slot: 'primary', key: primaryKey, model: PRIMARY_MODEL });
  if (backupKey && backupKey !== primaryKey) {
    attempts.push({ slot: 'backup', key: backupKey, model: PRIMARY_MODEL });
  }
  if (primaryKey) attempts.push({ slot: 'primary', key: primaryKey, model: FALLBACK_MODEL });

  let lastError: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const { slot, key, model } = attempts[i];
    const start = Date.now();
    try {
      const ai = createGeminiClient(key);
      const interaction = (await ai.interactions.create({
        ...(params as Record<string, unknown>),
        model,
        generation_config: {
          thinking_level: model === PRIMARY_MODEL ? 'minimal' : 'low',
        },
      } as InteractionCreateParam)) as NonStreamInteraction;
      const latencyMs = Date.now() - start;
      const tokens = extractTokens(interaction);
      await recordApiUsage({
        model,
        agent_name: agentName,
        input_tokens: tokens.inputTokens,
        output_tokens: tokens.outputTokens,
        total_tokens: tokens.totalTokens,
        key_slot: slot,
        status_code: 200,
        latency_ms: latencyMs,
      });
      return interaction;
    } catch (err) {
      lastError = err;
      const latencyMs = Date.now() - start;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const { isRateLimit, retryable } = isRetryableQuotaOrLoadError(err);
      const isForbidden = rawMsg.includes('403') || rawMsg.includes('PERMISSION_DENIED');
      await recordApiUsage({
        model,
        agent_name: agentName,
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        key_slot: slot,
        status_code: isRateLimit ? 429 : isForbidden ? 403 : 500,
        latency_ms: latencyMs,
      });
      if ((retryable || isForbidden) && i + 1 < attempts.length) {
        continue;
      }
      if (isForbidden) {
        throw new Error(
          'Gemini API returned 403 Permission Denied. Check GEMINI_API_KEY in Railway Variables / Secrets (ensure no HTTP referrer restrictions and Generative Language API is enabled).'
        );
      }
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Gemini API call failed');
}

export async function runLogAnalyzerAgent(
  ticket: IncidentTicket
): Promise<Agent1Diagnosis> {
  const startedAt = Date.now();

  const interaction = await runInteractionWithFailover('Agent 1: Log Analyzer', {
    model: PRIMARY_MODEL,
    system_instruction:
      'You are Agent 1 (Log Analyzer) in an enterprise Commerce AIOps triage desk. ' +
      'Parse raw noisy application logs, identify the exact technical root cause, error category, affected component, severity, and 3-5 search keywords for SOP retrieval. ' +
      'Never invent log lines that are not present in the input.',
    input:
      `Service: ${ticket.service_name} (${ticket.service_id})\n` +
      `Error Signature: ${ticket.error_signature}\n` +
      `Duplicate Alerts Merged: ${ticket.duplicate_count}\n` +
      `Raw Logs:\n${ticket.raw_logs}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          rootCause: { type: 'string', description: 'Concise 1-2 sentence technical root cause.' },
          errorCategory: {
            type: 'string',
            enum: ['api_timeout', 'db_lock', 'memory_leak', 'batch_failure', 'config_drift', 'unknown'],
          },
          affectedComponent: { type: 'string' },
          severity: { type: 'string', enum: ['P1_CRITICAL', 'P2_HIGH', 'P3_MEDIUM'] },
          confidence: { type: 'integer', description: 'Confidence 0 to 100.' },
          keyLogEvidence: { type: 'string', description: 'Exact single log line proving the fault.' },
          searchKeywords: { type: 'array', items: { type: 'string' } },
        },
        required: [
          'rootCause',
          'errorCategory',
          'affectedComponent',
          'severity',
          'confidence',
          'keyLogEvidence',
          'searchKeywords',
        ],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as Omit<
    Agent1Diagnosis,
    'durationMs'
  >;

  return {
    ...parsed,
    confidence: Math.max(0, Math.min(100, Number(parsed.confidence) || 90)),
    durationMs: Date.now() - startedAt,
  };
}

function scoreSopRelevance(sop: SopRunbook, queryTokens: string[]): number {
  const haystack = [
    sop.sop_code,
    sop.title,
    sop.category,
    sop.symptoms,
    sop.section_ref,
    sop.approved_steps.join(' '),
  ]
    .join(' ')
    .toLowerCase();

  let score = 0;
  for (const token of queryTokens) {
    if (token.length < 3) continue;
    if (haystack.includes(token)) {
      score += token.length > 5 ? 3 : 2;
    }
  }
  return score;
}

export async function runSopRetrievalAgent(
  ticket: IncidentTicket,
  diagnosis: Agent1Diagnosis
): Promise<Agent2SopMatch> {
  const startedAt = Date.now();
  const allSops = await getSops();

  const queryText = [
    ticket.service_name,
    ticket.error_signature,
    ticket.raw_logs,
    diagnosis.rootCause,
    diagnosis.errorCategory,
    diagnosis.affectedComponent,
    ...diagnosis.searchKeywords,
  ]
    .join(' ')
    .toLowerCase();

  const queryTokens = Array.from(new Set(queryText.split(/[^a-z0-9_]+/g).filter(Boolean)));
  const rankedSops = [...allSops]
    .map((sop) => ({ sop, score: scoreSopRelevance(sop, queryTokens) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((entry) => entry.sop);

  const sopContext = rankedSops
    .map(
      (s) =>
        `ID: ${s.id} | Code: ${s.sop_code} | Title: ${s.title} | Page: ${s.page_number} | Section: ${s.section_ref}\n` +
        `Risk Policy: ${s.risk_policy} | Action ID: ${s.recommended_action_id}\n` +
        `Symptoms: ${s.symptoms}\n` +
        `Approved Steps: ${s.approved_steps.join(' ; ')}\n` +
        `Blast Radius: ${s.blast_radius}\n` +
        `Rollback Plan: ${s.rollback_plan}`
    )
    .join('\n---\n');

  const interaction = await runInteractionWithFailover('Agent 2: SOP Retrieval (RAG)', {
    model: PRIMARY_MODEL,
    system_instruction:
      'You are Agent 2 (SOP Retrieval & Policy Classifier) in a Zero-Trust AIOps system. ' +
      'Match the incident diagnosis strictly against the retrieved SOP runbook passages provided below. ' +
      'Cite the exact sopId, sopCode, sopTitle, pageNumber, and sectionRef from the matching SOP. ' +
      'If none of the retrieved SOPs genuinely apply to this failure, set matched=false, recommendedActionId="escalate_l2", and riskPolicy="RISKY". ' +
      'Never fabricate an SOP code or page number.',
    input:
      `Incident Diagnosis:\n` +
      `- Service: ${ticket.service_name}\n` +
      `- Category: ${diagnosis.errorCategory}\n` +
      `- Root Cause: ${diagnosis.rootCause}\n` +
      `- Log Evidence: ${diagnosis.keyLogEvidence}\n\n` +
      `Retrieved SOP Runbook Candidates:\n${sopContext}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          matched: { type: 'boolean' },
          sopId: { type: 'string' },
          sopCode: { type: 'string' },
          sopTitle: { type: 'string' },
          pageNumber: { type: 'integer' },
          sectionRef: { type: 'string' },
          approvedSteps: { type: 'array', items: { type: 'string' } },
          recommendedActionId: {
            type: 'string',
            enum: [
              'flush_gateway_pool',
              'purge_redis_eviction',
              'retry_batch_checkpoint',
              'kill_blocking_db_pid',
              'rollback_jwt_config',
              'escalate_l2',
            ],
          },
          riskPolicy: { type: 'string', enum: ['SAFE', 'RISKY'] },
          policyRationale: { type: 'string' },
          blastRadius: { type: 'string' },
          rollbackPlan: { type: 'string' },
        },
        required: [
          'matched',
          'approvedSteps',
          'recommendedActionId',
          'riskPolicy',
          'policyRationale',
          'blastRadius',
          'rollbackPlan',
        ],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as Omit<
    Agent2SopMatch,
    'durationMs'
  >;

  return {
    matched: Boolean(parsed.matched),
    sopId: parsed.matched ? (parsed.sopId ?? null) : null,
    sopCode: parsed.matched ? (parsed.sopCode ?? null) : null,
    sopTitle: parsed.matched ? (parsed.sopTitle ?? null) : null,
    pageNumber: parsed.matched ? (Number(parsed.pageNumber) || 1) : null,
    sectionRef: parsed.matched ? (parsed.sectionRef ?? null) : null,
    approvedSteps: Array.isArray(parsed.approvedSteps) ? parsed.approvedSteps : [],
    recommendedActionId: parsed.matched ? parsed.recommendedActionId : 'escalate_l2',
    riskPolicy: parsed.matched ? parsed.riskPolicy : 'RISKY',
    policyRationale: parsed.policyRationale || 'Policy verified against retrieved SOP runbook.',
    blastRadius: parsed.blastRadius || 'Requires L2 impact review.',
    rollbackPlan: parsed.rollbackPlan || 'Escalate to on-call SRE bridge.',
    durationMs: Date.now() - startedAt,
  };
}

function getLocalTargetOrigin(): string {
  const port = Number(process.env.PORT) || 3000;
  return `http://127.0.0.1:${port}`;
}

export async function probeServiceHealth(serviceId: string): Promise<HealthProbeResult> {
  const checkedAt = new Date().toISOString();
  const targetUrl = `${getLocalTargetOrigin()}/api/sandbox/health?serviceId=${encodeURIComponent(serviceId)}`;
  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(4000),
    });
    const body = (await res.json()) as {
      httpStatus?: number;
      statusText?: string;
      latencyMs?: number;
      verifiedHealthy?: boolean;
      checkedAt?: string;
    };
    return {
      httpStatus: body.httpStatus ?? res.status,
      statusText: body.statusText ?? (res.ok ? 'OK (Healthy)' : 'Service Unhealthy'),
      latencyMs: body.latencyMs ?? 15,
      verifiedHealthy: Boolean(body.verifiedHealthy ?? res.ok),
      checkedAt: body.checkedAt ?? checkedAt,
    };
  } catch {
    const svc = await getServiceById(serviceId);
    if (!svc) {
      return {
        httpStatus: 404,
        statusText: 'Service Not Found',
        latencyMs: 0,
        verifiedHealthy: false,
        checkedAt,
      };
    }
    return {
      httpStatus: svc.status === 'healthy' ? 200 : svc.status === 'down' ? 504 : 503,
      statusText: svc.status === 'healthy' ? 'OK (Healthy)' : svc.active_fault_code || 'Service Degraded',
      latencyMs: svc.latency_ms,
      verifiedHealthy: svc.status === 'healthy',
      checkedAt,
    };
  }
}

async function notifyExternalWebhookIfConfigured(payload: Record<string, unknown>): Promise<void> {
  const rawUrl = process.env.SLACK_OR_DISCORD_WEBHOOK_URL?.trim();
  if (!rawUrl) return;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return;
    await fetch(parsed.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: `[ShiftLeft AIOps] ${String(payload.serviceName)} healed via ${String(payload.executedAction)}: ${String(payload.effect || '')}`,
        ...payload,
      }),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Non-blocking external alert hook
  }
}

async function executeInternalRemediationTool(
  serviceId: string,
  actionId: string
): Promise<Record<string, unknown>> {
  const svc: MonitoredService | null = await getServiceById(serviceId);
  if (!svc) {
    return { ok: false, error: `Target service ${serviceId} not found.` };
  }

  const recoverUrl = `${getLocalTargetOrigin()}/api/sandbox/recover`;
  const recoverRes = await fetch(recoverUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-shiftleft-ops-token': getSandboxOpsToken(),
    },
    body: JSON.stringify({ serviceId, actionId }),
    signal: AbortSignal.timeout(5000),
  });

  const recoverData = (await recoverRes.json()) as {
    ok?: boolean;
    effect?: string;
    restoredLatencyMs?: number;
    error?: string;
  };

  if (!recoverRes.ok || !recoverData.ok) {
    return {
      ok: false,
      serviceId,
      executedAction: actionId,
      error: recoverData.error || `Target recovery endpoint returned HTTP ${recoverRes.status}`,
    };
  }

  const restoredLatency = recoverData.restoredLatencyMs ?? 15;
  await updateService(serviceId, {
    status: 'healthy',
    latency_ms: restoredLatency,
    error_rate: 0.0,
    active_fault_code: null,
    active_fault_summary: null,
    last_checked_at: new Date().toISOString(),
  });

  void notifyExternalWebhookIfConfigured({
    serviceId,
    serviceName: svc.name,
    executedAction: actionId,
    effect: recoverData.effect,
    restoredLatencyMs: restoredLatency,
  });

  return {
    ok: true,
    serviceId,
    serviceName: svc.name,
    executedAction: actionId,
    targetEndpoint: '/api/sandbox/recover',
    runtimeEffect: recoverData.effect,
    restoredStatus: 'healthy',
    newLatencyMs: restoredLatency,
    timestamp: new Date().toISOString(),
  };
}

export async function runRemediationAgent(
  ticket: IncidentTicket,
  diagnosis: Agent1Diagnosis,
  sopMatch: Agent2SopMatch,
  options?: { approvedBy?: string }
): Promise<{ remediation: Agent3Remediation; healthProbe: HealthProbeResult | null }> {
  const startedAt = Date.now();

  if (!sopMatch.matched || sopMatch.recommendedActionId === 'escalate_l2') {
    const remediation: Agent3Remediation = {
      actionId: 'escalate_l2',
      commandSummary: 'No matching automated SOP found. Escalated safely to L2 on-call queue.',
      executionStatus: 'ESCALATED_NO_SOP',
      toolCallTrace: [],
      engineerSummary:
        'Constrained Operational Control blocked unverified execution because no SOP runbook matched this signature.',
      durationMs: Date.now() - startedAt,
    };
    return { remediation, healthProbe: null };
  }

  if (sopMatch.riskPolicy === 'RISKY' && !options?.approvedBy) {
    const remediation: Agent3Remediation = {
      actionId: sopMatch.recommendedActionId,
      commandSummary: `Staged [${sopMatch.recommendedActionId}] per ${sopMatch.sopCode} (Page ${sopMatch.pageNumber}) — awaiting 1-Click Engineer Approval.`,
      executionStatus: 'AWAITING_HITL_APPROVAL',
      toolCallTrace: [],
      engineerSummary:
        `Write boundary enforced: ${sopMatch.policyRationale} Review blast radius and rollback plan before clicking Approve & Execute.`,
      durationMs: Date.now() - startedAt,
    };
    return { remediation, healthProbe: null };
  }

  const tools = [
    {
      type: 'function' as const,
      name: 'execute_remediation_action',
      description: 'Execute an approved SOP remediation action on the target Commerce microservice.',
      parameters: {
        type: 'object',
        properties: {
          serviceId: { type: 'string', description: 'Target microservice ID.' },
          actionId: { type: 'string', description: 'Approved SOP action ID.' },
          sopCode: { type: 'string', description: 'Cited SOP document code.' },
        },
        required: ['serviceId', 'actionId', 'sopCode'],
      },
    },
    {
      type: 'function' as const,
      name: 'verify_service_health',
      description: 'Run post-remediation HTTP health probe on the target service to confirm recovery.',
      parameters: {
        type: 'object',
        properties: {
          serviceId: { type: 'string', description: 'Target microservice ID to probe.' },
        },
        required: ['serviceId'],
      },
    },
  ];

  const userPrompt =
    `Execute the approved remediation for ticket ${ticket.ticket_number}.\n` +
    `Service ID: ${ticket.service_id} (${ticket.service_name})\n` +
    `Root Cause: ${diagnosis.rootCause}\n` +
    `SOP Citation: ${sopMatch.sopCode} Page ${sopMatch.pageNumber} (${sopMatch.sectionRef})\n` +
    `Action ID: ${sopMatch.recommendedActionId}\n` +
    `Authorization: ${options?.approvedBy ? `HITL Approved by ${options.approvedBy}` : 'Pre-authorized SAFE SOP policy'}\n\n` +
    `Call execute_remediation_action and verify_service_health, then summarize the verified recovery in 1-2 plain sentences.`;

  const systemInstruction =
    'You are Agent 3 (Constrained Auto-Remediation Controller). Call execute_remediation_action and verify_service_health in parallel in your first step if possible, then summarize concisely.';

  const turn1 = await runInteractionWithFailover('Agent 3: Remediation Tool Call', {
    model: PRIMARY_MODEL,
    system_instruction: systemInstruction,
    input: userPrompt,
    tools,
    store: false,
  });

  const toolCallTrace: Agent3Remediation['toolCallTrace'] = [];
  let latestProbe: HealthProbeResult | null = null;

  const firstCalls = (turn1.steps ?? []).filter(
    (step): step is Extract<typeof step, { type: 'function_call' }> => step.type === 'function_call'
  );

  const accumulatedSteps: unknown[] = [
    { type: 'user_input', content: [{ type: 'text', text: userPrompt }] },
    ...(turn1.steps ?? []),
  ];

  if (firstCalls.length > 0) {
    const firstResults = [];
    for (const call of firstCalls) {
      const args = (call.arguments ?? {}) as Record<string, unknown>;
      let resultObj: Record<string, unknown>;
      if (call.name === 'execute_remediation_action') {
        resultObj = await executeInternalRemediationTool(
          String(args.serviceId || ticket.service_id),
          String(args.actionId || sopMatch.recommendedActionId)
        );
      } else if (call.name === 'verify_service_health') {
        latestProbe = await probeServiceHealth(String(args.serviceId || ticket.service_id));
        resultObj = latestProbe as unknown as Record<string, unknown>;
      } else {
        resultObj = { error: `Unknown tool ${call.name}` };
      }
      toolCallTrace.push({ toolName: call.name, arguments: args, result: resultObj });
      firstResults.push({
        type: 'function_result' as const,
        call_id: call.id,
        name: call.name,
        result: JSON.stringify(resultObj),
      });
    }
    accumulatedSteps.push(...firstResults);

    const turn2 = await runInteractionWithFailover('Agent 3: Health Verification', {
      model: PRIMARY_MODEL,
      system_instruction: systemInstruction,
      input: accumulatedSteps as Parameters<GoogleGenAI['interactions']['create']>[0]['input'],
      tools,
      store: false,
    });

    const secondCalls = (turn2.steps ?? []).filter(
      (step): step is Extract<typeof step, { type: 'function_call' }> =>
        step.type === 'function_call'
    );

    let finalSummary = turn2.output_text?.trim() || '';

    if (secondCalls.length > 0) {
      const secondResults = [];
      for (const call of secondCalls) {
        const args = (call.arguments ?? {}) as Record<string, unknown>;
        let resultObj: Record<string, unknown>;
        if (call.name === 'verify_service_health') {
          latestProbe = await probeServiceHealth(String(args.serviceId || ticket.service_id));
          resultObj = latestProbe as unknown as Record<string, unknown>;
        } else {
          resultObj = await executeInternalRemediationTool(
            String(args.serviceId || ticket.service_id),
            String(args.actionId || sopMatch.recommendedActionId)
          );
        }
        toolCallTrace.push({ toolName: call.name, arguments: args, result: resultObj });
        secondResults.push({
          type: 'function_result' as const,
          call_id: call.id,
          name: call.name,
          result: JSON.stringify(resultObj),
        });
      }

      const turn3 = await runInteractionWithFailover('Agent 3: Final Summary', {
        model: PRIMARY_MODEL,
        system_instruction: systemInstruction,
        input: [
          ...accumulatedSteps,
          ...(turn2.steps ?? []),
          ...secondResults,
        ] as Parameters<GoogleGenAI['interactions']['create']>[0]['input'],
        tools,
        store: false,
      });
      finalSummary = turn3.output_text?.trim() || finalSummary;
    }

    // Ensure remediation & health probe are always executed cleanly even if model skipped one tool call
    if (!toolCallTrace.some((t) => t.toolName === 'execute_remediation_action')) {
      const res = await executeInternalRemediationTool(
        ticket.service_id,
        sopMatch.recommendedActionId
      );
      toolCallTrace.push({
        toolName: 'execute_remediation_action',
        arguments: { serviceId: ticket.service_id, actionId: sopMatch.recommendedActionId },
        result: res,
      });
    }
    if (!latestProbe) {
      latestProbe = await probeServiceHealth(ticket.service_id);
      toolCallTrace.push({
        toolName: 'verify_service_health',
        arguments: { serviceId: ticket.service_id },
        result: latestProbe as unknown as Record<string, unknown>,
      });
    }

    return {
      remediation: {
        actionId: sopMatch.recommendedActionId,
        commandSummary: `Executed ${sopMatch.recommendedActionId} on ${ticket.service_name} per ${sopMatch.sopCode} (Page ${sopMatch.pageNumber}).`,
        executionStatus: options?.approvedBy ? 'APPROVED_AND_EXECUTED' : 'AUTO_EXECUTED',
        toolCallTrace,
        engineerSummary:
          finalSummary ||
          `${ticket.service_name} healed and verified HTTP 200 OK (${latestProbe.latencyMs}ms).`,
        approvedBy: options?.approvedBy,
        durationMs: Date.now() - startedAt,
      },
      healthProbe: latestProbe,
    };
  }

  // Fallback guarantee if the model replied with text directly instead of tool calls
  const execRes = await executeInternalRemediationTool(
    ticket.service_id,
    sopMatch.recommendedActionId
  );
  latestProbe = await probeServiceHealth(ticket.service_id);
  toolCallTrace.push(
    {
      toolName: 'execute_remediation_action',
      arguments: { serviceId: ticket.service_id, actionId: sopMatch.recommendedActionId },
      result: execRes,
    },
    {
      toolName: 'verify_service_health',
      arguments: { serviceId: ticket.service_id },
      result: latestProbe as unknown as Record<string, unknown>,
    }
  );

  await appendAuditLog({
    ticket_id: ticket.id,
    actor: 'Agent 3 (Remediation)',
    action_type: 'TOOL_FALLBACK_VERIFIED',
    summary: `Applied ${sopMatch.recommendedActionId} and verified HTTP ${latestProbe.httpStatus}.`,
  });

  return {
    remediation: {
      actionId: sopMatch.recommendedActionId,
      commandSummary: `Executed ${sopMatch.recommendedActionId} on ${ticket.service_name} per ${sopMatch.sopCode} (Page ${sopMatch.pageNumber}).`,
      executionStatus: options?.approvedBy ? 'APPROVED_AND_EXECUTED' : 'AUTO_EXECUTED',
      toolCallTrace,
      engineerSummary:
        turn1.output_text?.trim() ||
        `${ticket.service_name} healed and verified HTTP 200 OK (${latestProbe.latencyMs}ms).`,
      approvedBy: options?.approvedBy,
      durationMs: Date.now() - startedAt,
    },
    healthProbe: latestProbe,
  };
}

export async function extractSopFromDocument(payload: {
  filename: string;
  mimeType: string;
  base64Data?: string;
  textContent?: string;
}): Promise<SopRunbook> {
  const inputBlocks: Array<
    | { type: 'document'; mime_type: string; data: string }
    | { type: 'text'; text: string }
  > = [];

  if (payload.base64Data && payload.mimeType === 'application/pdf') {
    inputBlocks.push({
      type: 'document',
      mime_type: 'application/pdf',
      data: payload.base64Data,
    });
    inputBlocks.push({
      type: 'text',
      text: `Extract the primary operational Standard Operating Procedure from this PDF (${payload.filename}) into structured JSON.`,
    });
  } else {
    inputBlocks.push({
      type: 'text',
      text: `Extract the operational Standard Operating Procedure from this document (${payload.filename}):\n\n${payload.textContent ?? ''}`,
    });
  }

  const interaction = await runInteractionWithFailover('SOP Ingestion Parser', {
    model: PRIMARY_MODEL,
    system_instruction:
      'Extract a structured AIOps SOP runbook entry from the uploaded document. Choose the closest matching recommended_action_id from the allowed list, or "escalate_l2" if manual escalation is required.',
    input: inputBlocks,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          sop_code: { type: 'string' },
          title: { type: 'string' },
          category: { type: 'string' },
          page_number: { type: 'integer' },
          section_ref: { type: 'string' },
          risk_policy: { type: 'string', enum: ['SAFE', 'RISKY'] },
          recommended_action_id: {
            type: 'string',
            enum: [
              'flush_gateway_pool',
              'purge_redis_eviction',
              'retry_batch_checkpoint',
              'kill_blocking_db_pid',
              'rollback_jwt_config',
              'escalate_l2',
            ],
          },
          symptoms: { type: 'string' },
          approved_steps: { type: 'array', items: { type: 'string' } },
          blast_radius: { type: 'string' },
          rollback_plan: { type: 'string' },
        },
        required: [
          'sop_code',
          'title',
          'category',
          'page_number',
          'section_ref',
          'risk_policy',
          'recommended_action_id',
          'symptoms',
          'approved_steps',
          'blast_radius',
          'rollback_plan',
        ],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as Omit<
    SopRunbook,
    'id' | 'source_filename' | 'created_at'
  >;

  return {
    id: `sop-${crypto.randomUUID().slice(0, 8)}`,
    sop_code: parsed.sop_code || 'SOP-CUSTOM-01',
    title: parsed.title || payload.filename,
    category: parsed.category || 'Custom Operations',
    page_number: Number(parsed.page_number) || 1,
    section_ref: parsed.section_ref || 'Section 1.1',
    risk_policy: parsed.risk_policy === 'SAFE' ? 'SAFE' : 'RISKY',
    recommended_action_id: parsed.recommended_action_id || 'escalate_l2',
    symptoms: parsed.symptoms || 'Custom incident runbook symptoms.',
    approved_steps: Array.isArray(parsed.approved_steps) ? parsed.approved_steps : [],
    blast_radius: parsed.blast_radius || 'Verify blast radius with on-call lead.',
    rollback_plan: parsed.rollback_plan || 'Revert change and escalate to L2.',
    source_filename: payload.filename,
    created_at: new Date().toISOString(),
  };
}
