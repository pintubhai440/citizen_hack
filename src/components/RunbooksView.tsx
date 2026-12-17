import {
  BookOpen,
  FileUp,
  Loader2,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { RiskPolicy, SopRunbook } from '../types';

interface RunbooksViewProps {
  sops: SopRunbook[];
  onSopAdded: (sop: SopRunbook) => void;
}

export function RunbooksView({ sops, onSopAdded }: RunbooksViewProps) {
  const [search, setSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState<'ALL' | RiskPolicy>('ALL');
  const [selectedId, setSelectedId] = useState<string>(sops[0]?.id || '');
  const [uploading, setUploading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [savingManual, setSavingManual] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState({
    sop_code: 'SOP-COM-12',
    title: '',
    category: 'Commerce Ops',
    page_number: 1,
    section_ref: 'Section 2.1',
    risk_policy: 'SAFE' as RiskPolicy,
    recommended_action_id: 'flush_gateway_pool',
    symptoms: '',
    stepsText: '',
    blast_radius: 'Low — scoped to target service workers.',
    rollback_plan: 'Revert parameter change and notify on-call SRE.',
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sops.filter((s) => {
      if (riskFilter !== 'ALL' && s.risk_policy !== riskFilter) return false;
      if (!q) return true;
      return (
        s.sop_code.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.symptoms.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    });
  }, [sops, search, riskFilter]);

  const activeSop =
    filtered.find((s) => s.id === selectedId) || filtered[0] || sops[0] || null;

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploading(true);
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      let payload: Record<string, string> = {
        filename: file.name,
        mimeType: isPdf ? 'application/pdf' : 'text/plain',
      };

      if (isPdf) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        payload.base64Data = btoa(binary);
      } else {
        payload.textContent = await file.text();
      }

      const res = await fetch('/api/sops/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { sop?: SopRunbook; error?: string };
      if (!res.ok || !data.sop) {
        throw new Error(data.error || 'Failed to parse uploaded SOP document');
      }
      onSopAdded(data.sop);
      setSelectedId(data.sop.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSavingManual(true);
    try {
      const approved_steps = form.stepsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const res = await fetch('/api/sops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          approved_steps,
        }),
      });
      const data = (await res.json()) as { sop?: SopRunbook; error?: string };
      if (!res.ok || !data.sop) {
        throw new Error(data.error || 'Failed to save SOP');
      }
      onSopAdded(data.sop);
      setSelectedId(data.sop.id);
      setShowCreate(false);
      setForm((prev) => ({ ...prev, title: '', symptoms: '', stepsText: '' }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingManual(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Enterprise SOP Runbook Library
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Approved procedures indexed for Agent 2 RAG retrieval with exact page citations and risk guardrails.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.txt,.md"
            onChange={handleFileUpload}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {uploading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileUp className="w-3.5 h-3.5" />
            )}
            <span>{uploading ? 'Extracting SOP...' : 'Upload PDF / MD SOP'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Manual SOP</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreateManual}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Create New SOP Runbook</h3>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="text-slate-500 hover:text-slate-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">SOP Code</label>
              <input
                type="text"
                value={form.sop_code}
                onChange={(e) => setForm({ ...form, sop_code: e.target.value })}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                required
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Runbook Title</label>
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g. Checkout Redis Cluster Failover"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Page Number</label>
              <input
                type="number"
                min={1}
                value={form.page_number}
                onChange={(e) => setForm({ ...form, page_number: Number(e.target.value) || 1 })}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Risk Policy</label>
              <select
                value={form.risk_policy}
                onChange={(e) =>
                  setForm({ ...form, risk_policy: e.target.value as RiskPolicy })
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="SAFE">SAFE (Auto-Heal)</option>
                <option value="RISKY">RISKY (1-Click HITL Approval)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Remediation Tool
              </label>
              <select
                value={form.recommended_action_id}
                onChange={(e) =>
                  setForm({ ...form, recommended_action_id: e.target.value })
                }
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
              >
                <option value="flush_gateway_pool">flush_gateway_pool</option>
                <option value="purge_redis_eviction">purge_redis_eviction</option>
                <option value="retry_batch_checkpoint">retry_batch_checkpoint</option>
                <option value="kill_blocking_db_pid">kill_blocking_db_pid</option>
                <option value="rollback_jwt_config">rollback_jwt_config</option>
                <option value="escalate_l2">escalate_l2</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Section Ref</label>
              <input
                type="text"
                value={form.section_ref}
                onChange={(e) => setForm({ ...form, section_ref: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Error Symptoms &amp; Log Signatures
              </label>
              <textarea
                rows={3}
                value={form.symptoms}
                onChange={(e) => setForm({ ...form, symptoms: e.target.value })}
                placeholder="Keywords, HTTP error codes, or exception messages..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Approved Steps (one per line)
              </label>
              <textarea
                rows={3}
                value={form.stepsText}
                onChange={(e) => setForm({ ...form, stepsText: e.target.value })}
                placeholder="1. Inspect upstream sockets..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingManual}
              className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
            >
              {savingManual ? 'Saving...' : 'Save SOP Runbook'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filter */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="relative flex-1 min-w-[260px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search SOP code, error symptom, or service..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {(['ALL', 'SAFE', 'RISKY'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setRiskFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                riskFilter === tab
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab === 'ALL' ? 'All Runbooks' : tab === 'SAFE' ? 'Safe Auto-Heal' : 'Risky HITL'}
            </button>
          ))}
        </div>
      </div>

      {/* Split View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl divide-y divide-slate-200 overflow-hidden">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No SOP runbooks match your search filter.
            </div>
          ) : (
            filtered.map((sop) => {
              const selected = activeSop?.id === sop.id;
              return (
                <button
                  key={sop.id}
                  type="button"
                  onClick={() => setSelectedId(sop.id)}
                  className={`w-full text-left px-5 py-4 transition-colors ${
                    selected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 font-mono">
                    <span className="font-semibold text-slate-900">{sop.sop_code}</span>
                    <span>
                      Page {sop.page_number} · {sop.risk_policy}
                    </span>
                  </div>
                  <div className="text-sm font-medium text-slate-900 mt-1">{sop.title}</div>
                  <div className="text-xs text-slate-500 mt-1">
                    {sop.category} · Tool: {sop.recommended_action_id}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          {activeSop ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <div className="flex items-center gap-2 text-xs font-mono text-slate-500">
                    <span className="font-semibold text-slate-900">{activeSop.sop_code}</span>
                    <span aria-hidden="true">·</span>
                    <span>Page {activeSop.page_number}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeSop.section_ref}</span>
                  </div>
                  <h3 className="text-lg font-semibold text-slate-900 mt-1">{activeSop.title}</h3>
                  {activeSop.source_filename && (
                    <div className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Source: {activeSop.source_filename}</span>
                    </div>
                  )}
                </div>

                <div className="text-xs font-medium flex items-center gap-1.5">
                  {activeSop.risk_policy === 'SAFE' ? (
                    <span className="text-emerald-700 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4" />
                      <span>SAFE Policy</span>
                    </span>
                  ) : (
                    <span className="text-amber-700 flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4" />
                      <span>RISKY Policy (HITL)</span>
                    </span>
                  )}
                </div>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-500 mb-1.5">
                  Symptom &amp; Log Signatures
                </h4>
                <p className="text-sm text-slate-800 leading-relaxed">{activeSop.symptoms}</p>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-500 mb-2">
                  Approved Remediation Steps
                </h4>
                <ol className="list-decimal list-inside space-y-1.5 text-sm text-slate-800 bg-slate-50 border border-slate-200 rounded-lg p-4">
                  {activeSop.approved_steps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
                <div>
                  <h4 className="text-xs font-semibold text-slate-500 mb-1">Blast Radius</h4>
                  <p className="text-xs text-slate-700 leading-relaxed">{activeSop.blast_radius}</p>
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-slate-500 mb-1">Rollback Plan</h4>
                  <p className="text-xs text-slate-700 leading-relaxed">{activeSop.rollback_plan}</p>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
