import { Loader2, Send, X } from 'lucide-react';
import { useState } from 'react';
import type { MonitoredService } from '../types';

interface CustomAlertModalProps {
  isOpen: boolean;
  services: MonitoredService[];
  submitting: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    serviceId: string;
    faultCode: string;
    summary: string;
    rawLogs: string;
  }) => Promise<void>;
}

export function CustomAlertModal({
  isOpen,
  services,
  submitting,
  onClose,
  onSubmit,
}: CustomAlertModalProps) {
  const [serviceId, setServiceId] = useState(services[0]?.id || 'svc-checkout-gw');
  const [faultCode, setFaultCode] = useState('ERR_CUSTOM_GATEWAY_504');
  const [summary, setSummary] = useState('Upstream worker saturation triggered custom alert');
  const [rawLogs, setRawLogs] = useState(
    '2026-12-17T09:00:01Z ERROR [checkout-api-gw] upstream timed out (110: Connection timed out) while reading response header\n2026-12-17T09:00:02Z WARN [checkout-api-gw] worker_pool active=256/256, keepalive_sockets_hung=182'
  );

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawLogs.trim()) return;
    await onSubmit({
      serviceId: serviceId || services[0]?.id || 'svc-checkout-gw',
      faultCode,
      summary,
      rawLogs,
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl shadow-lg">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900">Inject Custom Alert &amp; Logs</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Target Microservice
              </label>
              <select
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Error Signature
              </label>
              <input
                type="text"
                value={faultCode}
                onChange={(e) => setFaultCode(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Alert Summary
            </label>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Raw Application Error Logs
            </label>
            <textarea
              rows={5}
              value={rawLogs}
              onChange={(e) => setRawLogs(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-900 text-slate-100 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              placeholder="Paste stack traces, database lock errors, or HTTP 504 gateway logs..."
              required
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>Ingest &amp; Run Agents</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
