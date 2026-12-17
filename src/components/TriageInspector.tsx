import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { HealthProbeResult, IncidentTicket } from '../types';

interface TriageInspectorProps {
  ticket: IncidentTicket | null;
  activeStage: string | null;
  approvingId: string | null;
  probingServiceId: string | null;
  onApprove: (ticketId: string) => void;
  onReject: (ticketId: string) => void;
  onProbeService: (serviceId: string) => Promise<HealthProbeResult | null>;
  onRetryPipeline: (ticketId: string) => void;
}

function formatDurationSeconds(sec: number): string {
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

function useLiveCountdown(deadlineIso: string | undefined, isResolved: boolean): {
  label: string;
  breached: boolean;
} {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!deadlineIso || isResolved) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadlineIso, isResolved]);

  if (!deadlineIso) return { label: '--:--', breached: false };
  const diffSec = Math.floor((new Date(deadlineIso).getTime() - now) / 1000);
  if (diffSec <= 0) {
    const overdue = Math.abs(diffSec);
    const m = String(Math.floor(overdue / 60)).padStart(2, '0');
    const s = String(overdue % 60).padStart(2, '0');
    return { label: `Breached +${m}:${s}`, breached: true };
  }
  const m = String(Math.floor(diffSec / 60)).padStart(2, '0');
  const s = String(diffSec % 60).padStart(2, '0');
  return { label: `${m}:${s} remaining`, breached: false };
}

export function TriageInspector({
  ticket,
  activeStage,
  approvingId,
  probingServiceId,
  onApprove,
  onReject,
  onProbeService,
  onRetryPipeline,
}: TriageInspectorProps) {
  const [showRawLogs, setShowRawLogs] = useState(true);
  const [liveProbe, setLiveProbe] = useState<HealthProbeResult | null>(null);

  useEffect(() => {
    setLiveProbe(null);
  }, [ticket?.id]);

  const isTerminal = ticket?.status === 'RESOLVED' || ticket?.status === 'ESCALATED';
  const slaState = useLiveCountdown(ticket?.sla_deadline_at, Boolean(isTerminal));

  if (!ticket) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 flex flex-col items-center justify-center text-center min-h-[540px]">
        <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600 mb-4">
          <Activity className="w-6 h-6" />
        </div>
        <h3 className="text-lg font-semibold text-slate-900">Select or trigger an incident</h3>
        <p className="text-sm text-slate-600 max-w-md mt-2 leading-relaxed">
          Trigger a fault on any Commerce microservice above or inject custom error logs to watch Agent 1 (Log Analyzer), Agent 2 (SOP RAG), and Agent 3 (Auto-Remediation) execute in real time.
        </p>
      </div>
    );
  }

  const probeToDisplay = liveProbe || ticket.health_probe;
  const isRunningThisTicket = activeStage !== null;
  const diag = ticket.agent1_diagnosis;
  const sop = ticket.agent2_sop_match;
  const rem = ticket.agent3_remediation;

  return (
    <div className="bg-white border border-slate-200 rounded-xl flex flex-col">
      {/* Header */}
      <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
            <span className="font-semibold text-slate-900">{ticket.ticket_number}</span>
            <span aria-hidden="true">·</span>
            <span>{ticket.severity.replace('_', ' ')}</span>
            <span aria-hidden="true">·</span>
            <span>{ticket.error_signature}</span>
            {ticket.duplicate_count > 1 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-blue-700 font-medium">
                  {ticket.duplicate_count} alerts deduplicated
                </span>
              </>
            )}
          </div>
          <h3 className="text-xl font-semibold text-slate-900 mt-1">{ticket.service_name}</h3>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="text-right">
            <div className="text-xs text-slate-500">SLA Compliance Timer</div>
            {ticket.status === 'RESOLVED' && ticket.resolution_seconds !== null ? (
              <div className="text-sm font-mono font-semibold text-emerald-700 tabular-nums flex items-center justify-end gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                <span>Resolved in {formatDurationSeconds(ticket.resolution_seconds)}</span>
              </div>
            ) : (
              <div
                className={`text-sm font-mono font-semibold tabular-nums flex items-center justify-end gap-1.5 ${
                  slaState.breached ? 'text-red-600' : 'text-amber-700'
                }`}
              >
                <Clock className="w-4 h-4" />
                <span>{slaState.label}</span>
              </div>
            )}
          </div>

          {!isTerminal && !isRunningThisTicket && !rem && (
            <button
              type="button"
              onClick={() => onRetryPipeline(ticket.id)}
              className="px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Run Agents</span>
            </button>
          )}
        </div>
      </div>

      {/* Raw Log Evidence */}
      <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70">
        <div className="flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setShowRawLogs((prev) => !prev)}
            className="text-xs font-medium text-slate-700 hover:text-slate-900 flex items-center gap-2"
          >
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
            <span>Raw Incoming Telemetry Logs</span>
            <span className="text-slate-400">({showRawLogs ? 'Hide' : 'Show'})</span>
          </button>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            Downtime impact: ${ticket.downtime_cost_per_min.toLocaleString()}/min
          </span>
        </div>
        {showRawLogs && (
          <pre className="mt-3 p-3.5 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono leading-relaxed overflow-x-auto whitespace-pre-wrap">
            {ticket.raw_logs}
          </pre>
        )}
      </div>

      {/* 4-Stage Multi-Agent Execution Trace */}
      <div className="divide-y divide-slate-200">
        {/* Stage 1: Agent 1 */}
        <div className="px-6 py-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <span className="w-6 h-6 rounded-md bg-slate-900 text-white text-xs font-mono font-semibold flex items-center justify-center">
                01
              </span>
              <h4 className="text-sm font-semibold text-slate-900">Log Analyzer Agent</h4>
            </div>
            {activeStage === 'analyzing' ? (
              <span className="text-xs font-medium text-blue-700 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Parsing raw stack trace...</span>
              </span>
            ) : diag ? (
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {diag.confidence}% confidence · {(diag.durationMs / 1000).toFixed(2)}s
              </span>
            ) : (
              <span className="text-xs text-slate-400">Queued</span>
            )}
          </div>

          {diag && (
            <div className="mt-3 space-y-2.5 text-sm">
              <p className="text-slate-800 leading-relaxed">{diag.rootCause}</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 font-mono">
                <span>Category: {diag.errorCategory}</span>
                <span aria-hidden="true">·</span>
                <span>Component: {diag.affectedComponent}</span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-700 overflow-x-auto">
                Evidence: {diag.keyLogEvidence}
              </div>
            </div>
          )}
        </div>

        {/* Stage 2: Agent 2 */}
        <div className="px-6 py-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <span className="w-6 h-6 rounded-md bg-slate-900 text-white text-xs font-mono font-semibold flex items-center justify-center">
                02
              </span>
              <h4 className="text-sm font-semibold text-slate-900">SOP Retrieval Agent (RAG)</h4>
            </div>
            {activeStage === 'retrieving_sop' ? (
              <span className="text-xs font-medium text-blue-700 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Searching SOP runbooks...</span>
              </span>
            ) : sop ? (
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {(sop.durationMs / 1000).toFixed(2)}s
              </span>
            ) : (
              <span className="text-xs text-slate-400">Waiting for Agent 1</span>
            )}
          </div>

          {sop && (
            <div className="mt-3 space-y-3 text-sm">
              {sop.matched ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-medium text-slate-900">
                      <BookOpen className="w-4 h-4 text-blue-600 shrink-0" />
                      <span>
                        {sop.sopCode} — {sop.sopTitle}
                      </span>
                    </div>
                    <div className="text-xs font-mono text-slate-600">
                      Page {sop.pageNumber} · {sop.sectionRef}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 text-xs font-medium">
                    {sop.riskPolicy === 'SAFE' ? (
                      <span className="text-emerald-700 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4" />
                        <span>Policy: SAFE (Auto-Remediation Authorized)</span>
                      </span>
                    ) : (
                      <span className="text-amber-700 flex items-center gap-1.5">
                        <ShieldAlert className="w-4 h-4" />
                        <span>Policy: RISKY (Human-in-the-Loop Approval Required)</span>
                      </span>
                    )}
                  </div>

                  <ol className="list-decimal list-inside space-y-1 text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-3">
                    {sop.approvedSteps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                </>
              ) : (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  No matching SOP runbook found in knowledge base. Automated remediation blocked by policy guardrail.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Stage 3: Agent 3 */}
        <div className="px-6 py-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <span className="w-6 h-6 rounded-md bg-slate-900 text-white text-xs font-mono font-semibold flex items-center justify-center">
                03
              </span>
              <h4 className="text-sm font-semibold text-slate-900">
                Constrained Auto-Remediation Agent
              </h4>
            </div>
            {activeStage === 'remediating' ? (
              <span className="text-xs font-medium text-blue-700 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Evaluating guardrail & executing...</span>
              </span>
            ) : rem ? (
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {(rem.durationMs / 1000).toFixed(2)}s
              </span>
            ) : (
              <span className="text-xs text-slate-400">Waiting for Agent 2</span>
            )}
          </div>

          {rem && (
            <div className="mt-3 space-y-3 text-sm">
              <p className="font-medium text-slate-900">{rem.commandSummary}</p>
              <p className="text-xs text-slate-600 leading-relaxed">{rem.engineerSummary}</p>

              {ticket.status === 'PENDING_APPROVAL' && sop && (
                <div className="p-4 rounded-lg bg-amber-50/80 border border-amber-200 space-y-3">
                  <div className="flex items-start gap-2.5 text-amber-900">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <div className="text-xs space-y-1.5">
                      <div>
                        <span className="font-semibold">Blast Radius:</span> {sop.blastRadius}
                      </div>
                      <div>
                        <span className="font-semibold">Rollback Plan:</span> {sop.rollbackPlan}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      disabled={approvingId === ticket.id}
                      onClick={() => onApprove(ticket.id)}
                      className="px-4 py-2 text-xs font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {approvingId === ticket.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>Approve &amp; Execute Fix</span>
                    </button>
                    <button
                      type="button"
                      disabled={approvingId === ticket.id}
                      onClick={() => onReject(ticket.id)}
                      className="px-4 py-2 text-xs font-medium bg-white text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject &amp; Escalate L3</span>
                    </button>
                  </div>
                </div>
              )}

              {rem.toolCallTrace.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-500">Executed Tool Calls</div>
                  <div className="bg-slate-50 border border-slate-200 rounded-lg divide-y divide-slate-200">
                    {rem.toolCallTrace.map((call, idx) => (
                      <div key={idx} className="p-2.5 text-xs font-mono text-slate-700 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {call.toolName}({JSON.stringify(call.arguments)})
                        </span>
                        <span className="text-emerald-700">OK</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Stage 4: Post-Remediation Health Verification */}
        <div className="px-6 py-5 bg-slate-50/50">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="w-6 h-6 rounded-md bg-slate-200 text-slate-800 text-xs font-mono font-semibold flex items-center justify-center">
                04
              </span>
              <h4 className="text-sm font-semibold text-slate-900">
                Post-Remediation Health Probe
              </h4>
            </div>
            <button
              type="button"
              disabled={probingServiceId === ticket.service_id}
              onClick={async () => {
                const res = await onProbeService(ticket.service_id);
                if (res) setLiveProbe(res);
              }}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-100 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  probingServiceId === ticket.service_id ? 'animate-spin' : ''
                }`}
              />
              <span>Verify Endpoint</span>
            </button>
          </div>

          {probeToDisplay ? (
            <div className="mt-3 flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
              <span
                className={`font-semibold flex items-center gap-1.5 ${
                  probeToDisplay.verifiedHealthy ? 'text-emerald-700' : 'text-red-600'
                }`}
              >
                {probeToDisplay.verifiedHealthy ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <XCircle className="w-4 h-4" />
                )}
                <span>
                  HTTP {probeToDisplay.httpStatus} {probeToDisplay.statusText}
                </span>
              </span>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="text-slate-600">Latency: {probeToDisplay.latencyMs}ms</span>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="text-slate-500">
                Checked {new Date(probeToDisplay.checkedAt).toLocaleTimeString()}
              </span>
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500">
              Health verification runs automatically once remediation executes.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
