import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  CopyPlus,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuditTrailView } from './components/AuditTrailView';
import { CustomAlertModal } from './components/CustomAlertModal';
import { LiveStoreView } from './components/LiveStoreView';
import { RunbooksView } from './components/RunbooksView';
import { TriageInspector } from './components/TriageInspector';
import { UsageSetupView } from './components/UsageSetupView';
import type {
  AuditLogEntry,
  FaultScenarioPreset,
  HealthProbeResult,
  IncidentTicket,
  MonitoredService,
  SopRunbook,
  UsageMetricsSummary,
} from './types';

type NavTab = 'triage' | 'shop' | 'runbooks' | 'audit' | 'setup';
type QueueFilter = 'ALL' | 'PENDING_APPROVAL' | 'RESOLVED';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(() =>
    typeof window !== 'undefined' && window.location.pathname === '/shop' ? 'shop' : 'triage'
  );
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [services, setServices] = useState<MonitoredService[]>([]);
  const [tickets, setTickets] = useState<IncidentTicket[]>([]);
  const [sops, setSops] = useState<SopRunbook[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [usage, setUsage] = useState<UsageMetricsSummary | null>(null);
  const [presets, setPresets] = useState<FaultScenarioPreset[]>([]);

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('ALL');
  const [queueSearch, setQueueSearch] = useState('');

  const [triggeringServiceId, setTriggeringServiceId] = useState<string | null>(null);
  const [activeStageByTicket, setActiveStageByTicket] = useState<Record<string, string>>({});
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [probingServiceId, setProbingServiceId] = useState<string | null>(null);
  const [resettingDemo, setResettingDemo] = useState(false);
  const [customModalOpen, setCustomModalOpen] = useState(false);

  const loadBootstrap = useCallback(async () => {
    try {
      const res = await fetch('/api/bootstrap');
      const data = (await res.json()) as {
        services?: MonitoredService[];
        tickets?: IncidentTicket[];
        sops?: SopRunbook[];
        auditLogs?: AuditLogEntry[];
        usage?: UsageMetricsSummary;
        presets?: FaultScenarioPreset[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Failed to load workspace');
      setServices(data.services ?? []);
      setTickets(data.tickets ?? []);
      setSops(data.sops ?? []);
      setAuditLogs(data.auditLogs ?? []);
      setUsage(data.usage ?? null);
      setPresets(data.presets ?? []);
      setSelectedTicketId((prev) => prev || data.tickets?.[0]?.id || null);
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to connect to backend');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Keep Triage Desk live-synced when SDK Middleware dispatches background pipelines or cross-tab traffic runs
  useEffect(() => {
    const hasInFlightTicket = tickets.some((t) =>
      ['OPEN', 'ANALYZING', 'SOP_RETRIEVED', 'REMEDIATING'].includes(t.status)
    );
    const hasDegradedService = services.some((s) => s.status !== 'healthy');
    if (!hasInFlightTicket && !hasDegradedService) return;
    const timer = window.setInterval(() => {
      void loadBootstrap();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [tickets, services, loadBootstrap]);

  const upsertTicketInState = useCallback((updated: IncidentTicket) => {
    setTickets((prev) => {
      const exists = prev.some((t) => t.id === updated.id);
      if (exists) return prev.map((t) => (t.id === updated.id ? updated : t));
      return [updated, ...prev];
    });
  }, []);

  const runAgentPipeline = useCallback(
    async (ticketId: string) => {
      try {
        setActiveStageByTicket((prev) => ({ ...prev, [ticketId]: 'analyzing' }));
        const res1 = await fetch(`/api/tickets/${ticketId}/analyze`, { method: 'POST' });
        const data1 = (await res1.json()) as { ticket?: IncidentTicket; error?: string };
        if (!res1.ok || !data1.ticket) throw new Error(data1.error || 'Agent 1 failed');
        upsertTicketInState(data1.ticket);

        setActiveStageByTicket((prev) => ({ ...prev, [ticketId]: 'retrieving_sop' }));
        const res2 = await fetch(`/api/tickets/${ticketId}/retrieve-sop`, { method: 'POST' });
        const data2 = (await res2.json()) as { ticket?: IncidentTicket; error?: string };
        if (!res2.ok || !data2.ticket) throw new Error(data2.error || 'Agent 2 failed');
        upsertTicketInState(data2.ticket);

        setActiveStageByTicket((prev) => ({ ...prev, [ticketId]: 'remediating' }));
        const res3 = await fetch(`/api/tickets/${ticketId}/remediate`, { method: 'POST' });
        const data3 = (await res3.json()) as { ticket?: IncidentTicket; error?: string };
        if (!res3.ok || !data3.ticket) throw new Error(data3.error || 'Agent 3 failed');
        upsertTicketInState(data3.ticket);

        await loadBootstrap();
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Agent pipeline execution failed');
      } finally {
        setActiveStageByTicket((prev) => {
          const next = { ...prev };
          delete next[ticketId];
          return next;
        });
      }
    },
    [loadBootstrap, upsertTicketInState]
  );

  const handleTriggerServiceFault = async (serviceId: string, duplicateMode = false) => {
    setErrorBanner(null);
    setTriggeringServiceId(serviceId);
    try {
      const preset = presets.find((p) => p.serviceId === serviceId);
      const res = await fetch(`/api/services/${serviceId}/fault`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetId: preset?.id }),
      });
      const data = (await res.json()) as {
        ticket?: IncidentTicket;
        deduplicated?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ticket) throw new Error(data.error || 'Fault trigger failed');

      upsertTicketInState(data.ticket);
      setSelectedTicketId(data.ticket.id);
      setServices((prev) =>
        prev.map((s) =>
          s.id === serviceId
            ? {
                ...s,
                status: data.ticket?.severity === 'P1_CRITICAL' ? 'down' : 'degraded',
                active_fault_code: data.ticket?.error_signature ?? s.active_fault_code,
              }
            : s
        )
      );

      if (!duplicateMode && !data.deduplicated) {
        await runAgentPipeline(data.ticket.id);
      } else {
        await loadBootstrap();
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to trigger fault');
    } finally {
      setTriggeringServiceId(null);
    }
  };

  const handleCustomAlertSubmit = async (payload: {
    serviceId: string;
    faultCode: string;
    summary: string;
    rawLogs: string;
  }) => {
    setErrorBanner(null);
    setTriggeringServiceId(payload.serviceId);
    try {
      const res = await fetch('/api/alerts/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        ticket?: IncidentTicket;
        deduplicated?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ticket) throw new Error(data.error || 'Custom alert failed');
      setCustomModalOpen(false);
      setActiveTab('triage');
      upsertTicketInState(data.ticket);
      setSelectedTicketId(data.ticket.id);

      if (!data.deduplicated) {
        await runAgentPipeline(data.ticket.id);
      } else {
        await loadBootstrap();
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Custom alert ingest failed');
    } finally {
      setTriggeringServiceId(null);
    }
  };

  const handleApproveTicket = async (ticketId: string) => {
    setErrorBanner(null);
    setApprovingId(ticketId);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engineerName: 'On-Call SRE Lead' }),
      });
      const data = (await res.json()) as { ticket?: IncidentTicket; error?: string };
      if (!res.ok || !data.ticket) throw new Error(data.error || 'Approval failed');
      upsertTicketInState(data.ticket);
      await loadBootstrap();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Approval execution failed');
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectTicket = async (ticketId: string) => {
    setErrorBanner(null);
    setApprovingId(ticketId);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/reject`, { method: 'POST' });
      const data = (await res.json()) as { ticket?: IncidentTicket; error?: string };
      if (!res.ok || !data.ticket) throw new Error(data.error || 'Rejection failed');
      upsertTicketInState(data.ticket);
      await loadBootstrap();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to escalate');
    } finally {
      setApprovingId(null);
    }
  };

  const handleProbeService = async (serviceId: string): Promise<HealthProbeResult | null> => {
    setProbingServiceId(serviceId);
    try {
      const res = await fetch(`/api/services/${serviceId}/probe`);
      const data = (await res.json()) as HealthProbeResult;
      await loadBootstrap();
      return data;
    } catch {
      return null;
    } finally {
      setProbingServiceId(null);
    }
  };

  const handleResetDemo = async () => {
    setResettingDemo(true);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/demo/reset', { method: 'POST' });
      if (!res.ok) throw new Error('Failed to reset demo workspace');
      setSelectedTicketId(null);
      await loadBootstrap();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Demo reset failed');
    } finally {
      setResettingDemo(false);
    }
  };

  // Real calculated ROI metrics from resolved tickets
  const metrics = useMemo(() => {
    const resolved = tickets.filter((t) => t.status === 'RESOLVED');
    const autoHealed = resolved.filter((t) => t.resolution_mode === 'AUTO_HEALED');
    const pendingApproval = tickets.filter((t) => t.status === 'PENDING_APPROVAL');
    const openOrActive = tickets.filter(
      (t) => t.status !== 'RESOLVED' && t.status !== 'ESCALATED'
    );

    const avgMttrSec =
      resolved.length > 0
        ? resolved.reduce((sum, t) => sum + (t.resolution_seconds ?? 0), 0) / resolved.length
        : null;

    const deflectionPct =
      tickets.length > 0 ? Math.round((autoHealed.length / tickets.length) * 100) : 0;

    // 53-minute industry median manual MTTR minus actual resolution minutes * service $/min
    const costSavedUsd = resolved.reduce((sum, t) => {
      const actualMin = (t.resolution_seconds ?? 10) / 60;
      const savedMin = Math.max(0, 53 - actualMin);
      return sum + Math.round(savedMin * t.downtime_cost_per_min);
    }, 0);

    return {
      avgMttrSec,
      deflectionPct,
      costSavedUsd,
      pendingCount: pendingApproval.length,
      openCount: openOrActive.length,
    };
  }, [tickets]);

  const filteredTickets = useMemo(() => {
    const q = queueSearch.trim().toLowerCase();
    return tickets.filter((t) => {
      if (queueFilter === 'PENDING_APPROVAL' && t.status !== 'PENDING_APPROVAL') return false;
      if (queueFilter === 'RESOLVED' && t.status !== 'RESOLVED') return false;
      if (!q) return true;
      return (
        t.ticket_number.toLowerCase().includes(q) ||
        t.service_name.toLowerCase().includes(q) ||
        t.error_signature.toLowerCase().includes(q)
      );
    });
  }, [tickets, queueFilter, queueSearch]);

  const selectedTicket =
    tickets.find((t) => t.id === selectedTicketId) || filteredTickets[0] || null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: Brand wordmark — 4 concise nav links — 1 primary action */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-6 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('triage')}
            className="text-lg font-display font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ShiftLeft AIOps
          </button>

          <nav className="flex items-center gap-6 text-sm font-medium overflow-x-auto">
            {(
              [
                { id: 'triage', label: 'Triage Desk' },
                { id: 'shop', label: 'Live Store' },
                { id: 'runbooks', label: 'Runbooks' },
                { id: 'audit', label: 'Audit Trail' },
                { id: 'setup', label: 'Quota & Setup' },
              ] as const
            ).map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setCustomModalOpen(true)}
              className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Inject Custom Alert</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6 space-y-6">
        {errorBanner && (
          <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 flex items-center justify-between gap-4">
            <span>{errorBanner}</span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-xs font-medium underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 flex items-center justify-center gap-3 text-sm text-slate-600">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>Loading AIOps Triage Workspace...</span>
          </div>
        ) : activeTab === 'triage' ? (
          <>
            {/* 4-Column ROI & SLA KPI Strip */}
            <section className="bg-white border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
              <div className="p-5">
                <div className="text-xs font-medium text-slate-500">
                  Average MTTR (vs 53m Manual)
                </div>
                <div className="text-2xl font-display font-semibold text-slate-900 font-mono tabular-nums mt-1.5">
                  {metrics.avgMttrSec !== null ? `${metrics.avgMttrSec.toFixed(1)}s` : 'Ready'}
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Target: under 15s auto-heal
                </div>
              </div>

              <div className="p-5">
                <div className="text-xs font-medium text-slate-500">Shift-Left Deflection</div>
                <div className="text-2xl font-display font-semibold text-slate-900 font-mono tabular-nums mt-1.5">
                  {metrics.deflectionPct}%
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Resolved autonomously at L0
                </div>
              </div>

              <div className="p-5">
                <div className="text-xs font-medium text-slate-500">Downtime Cost Saved</div>
                <div className="text-2xl font-display font-semibold text-emerald-700 font-mono tabular-nums mt-1.5">
                  ${metrics.costSavedUsd.toLocaleString()}
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Based on Commerce $/min SLA rates
                </div>
              </div>

              <div className="p-5">
                <div className="text-xs font-medium text-slate-500">
                  Human Approval Queue
                </div>
                <div
                  className={`text-2xl font-display font-semibold font-mono tabular-nums mt-1.5 ${
                    metrics.pendingCount > 0 ? 'text-amber-700' : 'text-slate-900'
                  }`}
                >
                  {metrics.pendingCount} pending
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  {metrics.openCount} active total in desk
                </div>
              </div>
            </section>

            {/* Live Commerce Microservices Fault Simulator */}
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Commerce Microservices &amp; Live Fault Simulator
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Trigger any failure below to break the live service endpoint and launch the 3-agent recovery pipeline.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={resettingDemo}
                    onClick={() => void handleResetDemo()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    title="Clear test tickets and reset sandbox services to healthy baseline"
                  >
                    <RotateCcw className={`w-3.5 h-3.5 ${resettingDemo ? 'animate-spin' : ''}`} />
                    <span>{resettingDemo ? 'Resetting...' : 'Reset Demo'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadBootstrap()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Sync Health</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-6">Service</th>
                      <th className="py-2.5 px-4">Health State</th>
                      <th className="py-2.5 px-4 text-right">Latency</th>
                      <th className="py-2.5 px-4 text-right">Downtime Cost</th>
                      <th className="py-2.5 px-6 text-right">Live Simulation Controls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {services.map((svc) => {
                      const preset = presets.find((p) => p.serviceId === svc.id);
                      const isTriggering = triggeringServiceId === svc.id;
                      const isBroken = svc.status !== 'healthy';

                      return (
                        <tr key={svc.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-6">
                            <div className="font-medium text-slate-900">{svc.name}</div>
                            <div className="text-xs text-slate-500 font-mono">
                              {preset ? `${preset.label} · ${preset.riskPolicy}` : svc.id}
                            </div>
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap">
                            {svc.status === 'healthy' ? (
                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                                <CheckCircle2 className="w-4 h-4" />
                                <span>Healthy (200 OK)</span>
                              </span>
                            ) : svc.status === 'degraded' ? (
                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
                                <ShieldAlert className="w-4 h-4" />
                                <span>Degraded ({svc.active_fault_code})</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600">
                                <AlertOctagon className="w-4 h-4" />
                                <span>Down ({svc.active_fault_code})</span>
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                            {svc.latency_ms}ms
                          </td>

                          <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                            ${svc.downtime_cost_per_min.toLocaleString()}/min
                          </td>

                          <td className="py-3 px-6 text-right">
                            <div className="inline-flex items-center justify-end gap-2">
                              <button
                                type="button"
                                disabled={probingServiceId === svc.id}
                                onClick={() => void handleProbeService(svc.id)}
                                className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                {probingServiceId === svc.id ? 'Probing...' : 'Probe'}
                              </button>

                              {isBroken && (
                                <button
                                  type="button"
                                  disabled={isTriggering}
                                  onClick={() => void handleTriggerServiceFault(svc.id, true)}
                                  className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                                  title="Send duplicate alert to test noise deduplication"
                                >
                                  <CopyPlus className="w-3.5 h-3.5" />
                                  <span>Duplicate Storm</span>
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={isTriggering}
                                onClick={() => void handleTriggerServiceFault(svc.id, false)}
                                className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                              >
                                {isTriggering ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Zap className="w-3.5 h-3.5" />
                                )}
                                <span>{isTriggering ? 'Running...' : 'Simulate Fault'}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 2-Column Triage Queue & Multi-Agent Inspector */}
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Queue */}
              <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
                <div className="p-4 border-b border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">Incident Queue</h3>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {filteredTickets.length} tickets
                    </span>
                  </div>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={queueSearch}
                      onChange={(e) => setQueueSearch(e.target.value)}
                      placeholder="Filter ticket or service..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                    {(
                      [
                        { id: 'ALL', label: 'All' },
                        { id: 'PENDING_APPROVAL', label: 'HITL Queue' },
                        { id: 'RESOLVED', label: 'Resolved' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setQueueFilter(tab.id)}
                        className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                          queueFilter === tab.id
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="divide-y divide-slate-200 max-h-[640px] overflow-y-auto">
                  {filteredTickets.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-500 space-y-2">
                      <Activity className="w-5 h-5 mx-auto text-slate-400" />
                      <div>No incidents in this view yet.</div>
                      <div>Click Simulate Fault on any service above to start.</div>
                    </div>
                  ) : (
                    filteredTickets.map((t) => {
                      const isSelected = selectedTicket?.id === t.id;
                      const stage = activeStageByTicket[t.id];
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setSelectedTicketId(t.id)}
                          className={`w-full text-left px-4 py-3.5 transition-colors ${
                            isSelected ? 'bg-slate-100/80' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                            <span className="font-semibold text-slate-900">{t.ticket_number}</span>
                            <span
                              className={
                                t.status === 'RESOLVED'
                                  ? 'text-emerald-700 font-medium'
                                  : t.status === 'PENDING_APPROVAL'
                                    ? 'text-amber-700 font-medium'
                                    : t.status === 'ESCALATED'
                                      ? 'text-red-600 font-medium'
                                      : 'text-blue-700 font-medium'
                              }
                            >
                              {stage
                                ? stage.replace('_', ' ')
                                : t.status.replace('_', ' ')}
                            </span>
                          </div>
                          <div className="text-sm font-medium text-slate-900 mt-1 truncate">
                            {t.service_name}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 mt-1 font-mono tabular-nums">
                            <span className="truncate">{t.error_signature}</span>
                            {t.resolution_seconds !== null ? (
                              <span className="text-emerald-700 shrink-0">
                                {t.resolution_seconds.toFixed(1)}s
                              </span>
                            ) : t.duplicate_count > 1 ? (
                              <span className="text-blue-700 shrink-0">
                                {t.duplicate_count} merged
                              </span>
                            ) : null}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right 4-Stage Agent Inspector */}
              <div className="lg:col-span-8">
                <TriageInspector
                  ticket={selectedTicket}
                  activeStage={
                    selectedTicket ? (activeStageByTicket[selectedTicket.id] ?? null) : null
                  }
                  approvingId={approvingId}
                  probingServiceId={probingServiceId}
                  onApprove={(id) => void handleApproveTicket(id)}
                  onReject={(id) => void handleRejectTicket(id)}
                  onProbeService={handleProbeService}
                  onRetryPipeline={(id) => void runAgentPipeline(id)}
                />
              </div>
            </section>
          </>
        ) : activeTab === 'shop' ? (
          <LiveStoreView
            onNavigateToTriage={(ticketId) => {
              if (ticketId) setSelectedTicketId(ticketId);
              setActiveTab('triage');
            }}
            onSyncWorkspace={loadBootstrap}
          />
        ) : activeTab === 'runbooks' ? (
          <RunbooksView
            sops={sops}
            onSopAdded={(newSop) => {
              setSops((prev) => [newSop, ...prev]);
              void loadBootstrap();
            }}
          />
        ) : activeTab === 'audit' ? (
          <AuditTrailView logs={auditLogs} />
        ) : (
          <UsageSetupView usage={usage} onRefreshUsage={loadBootstrap} />
        )}
      </main>

      <CustomAlertModal
        isOpen={customModalOpen}
        services={services}
        submitting={triggeringServiceId !== null}
        onClose={() => setCustomModalOpen(false)}
        onSubmit={handleCustomAlertSubmit}
      />
    </div>
  );
}
