import { Check, Copy, Database, KeyRound, RefreshCw, Terminal } from 'lucide-react';
import { useState } from 'react';
import type { UsageMetricsSummary } from '../types';

interface UsageSetupViewProps {
  usage: UsageMetricsSummary | null;
  onRefreshUsage: () => Promise<void>;
}

export function UsageSetupView({ usage, onRefreshUsage }: UsageSetupViewProps) {
  const [schemaSql, setSchemaSql] = useState<string | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleCopySql = async () => {
    let sql = schemaSql;
    if (!sql) {
      const res = await fetch('/api/schema-sql');
      const data = (await res.json()) as { sql?: string };
      sql = data.sql || '';
      setSchemaSql(sql);
    }
    if (sql) {
      await navigator.clipboard.writeText(sql);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 2500);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshUsage();
    } finally {
      setRefreshing(false);
    }
  };

  const dbUsedMb =
    usage?.dbSizeBytes !== null && usage?.dbSizeBytes !== undefined
      ? usage.dbSizeBytes / (1024 * 1024)
      : null;
  const dbLimitMb = usage ? usage.dbLimitBytes / (1024 * 1024) : 500;
  const dbPercent =
    dbUsedMb !== null ? Math.min(100, Number(((dbUsedMb / dbLimitMb) * 100).toFixed(2))) : null;

  const webhookCurl = `curl -X POST ${window.location.origin}/api/alerts/ingest \\
  -H "Content-Type: application/json" \\
  -d '{"serviceId":"svc-checkout-gw","faultCode":"ERR_GW_504_POOL_EXHAUSTED","autoRun":true,"rawLogs":"ERROR [checkout-api-gw] upstream timed out (110) HTTP 504"}'`;

  const sdkSnippet = `// Drop-in Express error interceptor for any external Node/TypeScript product
app.use((err, req, res, next) => {
  fetch('${window.location.origin}/api/alerts/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      serviceId: 'svc-checkout-gw',
      faultCode: err.code || 'ERR_HTTP_500',
      autoRun: true,
      rawLogs: err.stack || err.message,
    }),
  }).catch(() => {});
  res.status(500).json({ error: 'Service temporarily degraded; ShiftLeft AIOps alerted.' });
});`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            API Usage, Database Storage &amp; Deployment Setup
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Real token telemetry reported by Gemini interactions, PostgreSQL size usage, and portable Supabase setup.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={refreshing}
          className="px-4 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>Refresh Metrics</span>
        </button>
      </div>

      {/* Real Usage Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Gemini Usage Card */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-slate-700" />
              <h3 className="text-sm font-semibold text-slate-900">Gemini API Consumption</h3>
            </div>
            <span
              className={`text-xs font-medium ${
                usage?.geminiConfigured ? 'text-emerald-700' : 'text-red-600'
              }`}
            >
              {usage?.geminiConfigured ? 'Key Configured' : 'Key Missing'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-4 pt-2 border-t border-slate-200">
            <div>
              <div className="text-xs text-slate-500">Requests (Last 60s)</div>
              <div className="text-xl font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                {usage?.callsLastMinute ?? 0}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Requests Today</div>
              <div className="text-xl font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                {usage?.callsToday ?? 0}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Total Logged Tokens</div>
              <div className="text-xl font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                {(usage?.totalTokens ?? 0).toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">429 Rate Limit Hits</div>
              <div
                className={`text-xl font-mono font-semibold tabular-nums mt-0.5 ${
                  (usage?.rateLimitHits ?? 0) > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {usage?.rateLimitHits ?? 0}
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-600 leading-relaxed pt-2 border-t border-slate-200">
            Backup failover key (`GEMINI_API_KEY_BACKUP`):{' '}
            <span className="font-medium text-slate-900">
              {usage?.backupKeyConfigured ? 'Active & Ready' : 'Optional (Not Set)'}
            </span>
            . Counts reflect exact tokens returned by Gemini per interaction.
          </div>
        </div>

        {/* Supabase Storage Card */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-slate-700" />
              <h3 className="text-sm font-semibold text-slate-900">Supabase PostgreSQL Storage</h3>
            </div>
            <span
              className={`text-xs font-medium ${
                usage?.storageMode === 'supabase' ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {usage?.storageMode === 'supabase'
                ? 'Connected to Supabase'
                : 'Local Store (Add Secrets for Supabase)'}
            </span>
          </div>

          <div className="pt-2 border-t border-slate-200 space-y-2">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-slate-600">
                Used: {dbUsedMb !== null ? `${dbUsedMb.toFixed(2)} MB` : 'Pending SQL RPC'}
              </span>
              <span className="text-slate-900 font-semibold">
                {dbPercent !== null ? `${dbPercent}% of 500 MB` : '500 MB Free Tier'}
              </span>
            </div>
            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-300"
                style={{ width: `${Math.max(dbPercent ?? 1, 2)}%` }}
              />
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-600">
              Run `supabase_schema.sql` once in Supabase SQL Editor.
            </span>
            <button
              type="button"
              onClick={handleCopySql}
              className="px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedSql ? 'Copied SQL Schema' : 'Copy Supabase SQL'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* External Webhook Demo */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-slate-700" />
          <h3 className="text-sm font-semibold text-slate-900">
            Live External Webhook Endpoint (Datadog / Prometheus / cURL)
          </h3>
        </div>
        <p className="text-xs text-slate-600">
          Any monitoring tool or live pitch script can send alerts directly to `/api/alerts/ingest` (`autoRun: true` executes Agents 1–3 automatically). Duplicate alerts for an active signature automatically deduplicate.
        </p>
        <pre className="p-3.5 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto">
          {webhookCurl}
        </pre>
        <div className="pt-1 text-xs font-medium text-slate-700">
          Drop-in Product SDK Middleware (Express / Node.js)
        </div>
        <pre className="p-3.5 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto">
          {sdkSnippet}
        </pre>
      </div>

      {/* Recent API Call Ledger */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Recent AI Agent Calls</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-2.5 px-4">Time</th>
                <th className="py-2.5 px-4">Agent</th>
                <th className="py-2.5 px-4">Key Slot</th>
                <th className="py-2.5 px-4 text-right">Tokens</th>
                <th className="py-2.5 px-4 text-right">Latency</th>
                <th className="py-2.5 px-4 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs font-mono tabular-nums">
              {!usage || usage.recentCalls.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center font-sans text-slate-500">
                    No Gemini API calls recorded yet.
                  </td>
                </tr>
              ) : (
                usage.recentCalls.map((call) => (
                  <tr key={call.id}>
                    <td className="py-2.5 px-4 text-slate-500">
                      {new Date(call.created_at).toLocaleTimeString()}
                    </td>
                    <td className="py-2.5 px-4 font-sans font-medium text-slate-900">
                      {call.agent_name}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{call.key_slot}</td>
                    <td className="py-2.5 px-4 text-right text-slate-900">
                      {call.total_tokens.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 text-right text-slate-600">{call.latency_ms}ms</td>
                    <td
                      className={`py-2.5 px-4 text-right font-semibold ${
                        call.status_code === 200 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {call.status_code}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
