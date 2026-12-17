import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import type {
  AuditLogEntry,
  IncidentTicket,
  MonitoredService,
  SopRunbook,
  UsageMetricsSummary,
} from '../src/types.ts';
import { getInitialServices, getInitialSops } from './seed.ts';

interface LocalStoreData {
  services: MonitoredService[];
  sops: SopRunbook[];
  tickets: IncidentTicket[];
  auditLogs: AuditLogEntry[];
  apiUsageLogs: Array<{
    id: number;
    model: string;
    agent_name: string;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    key_slot: string;
    status_code: number;
    latency_ms: number;
    created_at: string;
  }>;
  nextAuditId: number;
  nextUsageId: number;
  nextTicketSeq: number;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_FILE = path.join(DATA_DIR, 'shiftleft-store.json');

let supabaseClient: SupabaseClient | null = null;
let supabaseInitAttempted = false;
let supabaseSeeded = false;

function isValidHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSupabaseConfigured(): boolean {
  return (
    isValidHttpUrl(process.env.SUPABASE_URL) &&
    Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim())
  );
}

function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!supabaseInitAttempted) {
    supabaseInitAttempted = true;
    supabaseClient = createClient(
      process.env.SUPABASE_URL!.trim(),
      process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(),
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
  }
  return supabaseClient;
}

function createEmptyLocalStore(): LocalStoreData {
  return {
    services: getInitialServices(),
    sops: getInitialSops(),
    tickets: [],
    auditLogs: [],
    apiUsageLogs: [],
    nextAuditId: 1,
    nextUsageId: 1,
    nextTicketSeq: 1001,
  };
}

let memoryStore: LocalStoreData | null = null;

function readLocalStore(): LocalStoreData {
  if (memoryStore) return memoryStore;
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as LocalStoreData;
      if (parsed && Array.isArray(parsed.services) && parsed.services.length > 0) {
        memoryStore = parsed;
        return memoryStore;
      }
    }
  } catch {
    // Fall through to clean initial seed
  }
  memoryStore = createEmptyLocalStore();
  writeLocalStore(memoryStore);
  return memoryStore;
}

function writeLocalStore(data: LocalStoreData): void {
  memoryStore = data;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch {
    // If filesystem is read-only, keep in-memory store without crashing
  }
}

async function ensureSupabaseSeeded(sb: SupabaseClient): Promise<void> {
  if (supabaseSeeded) return;
  const { data: existingServices, error: svcErr } = await sb
    .from('services')
    .select('id')
    .limit(1);
  if (svcErr) {
    throw new Error(`Supabase query failed: ${svcErr.message}`);
  }
  if (!existingServices || existingServices.length === 0) {
    const initialServices = getInitialServices();
    const { error: insSvcErr } = await sb.from('services').upsert(initialServices);
    if (insSvcErr) throw new Error(`Supabase service seed failed: ${insSvcErr.message}`);
  }

  const { data: existingSops, error: sopErr } = await sb
    .from('sops')
    .select('id')
    .limit(1);
  if (sopErr) {
    throw new Error(`Supabase SOP query failed: ${sopErr.message}`);
  }
  if (!existingSops || existingSops.length === 0) {
    const initialSops = getInitialSops();
    const { error: insSopErr } = await sb.from('sops').upsert(initialSops);
    if (insSopErr) throw new Error(`Supabase SOP seed failed: ${insSopErr.message}`);
  }
  supabaseSeeded = true;
}

export async function getServices(): Promise<MonitoredService[]> {
  const sb = getSupabase();
  if (sb) {
    await ensureSupabaseSeeded(sb);
    const { data, error } = await sb
      .from('services')
      .select('*')
      .order('downtime_cost_per_min', { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as MonitoredService[];
  }
  return readLocalStore().services;
}

export async function getServiceById(id: string): Promise<MonitoredService | null> {
  const sb = getSupabase();
  if (sb) {
    await ensureSupabaseSeeded(sb);
    const { data, error } = await sb.from('services').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as MonitoredService | null) ?? null;
  }
  return readLocalStore().services.find((s) => s.id === id) ?? null;
}

export async function updateService(
  id: string,
  patch: Partial<MonitoredService>
): Promise<MonitoredService | null> {
  const updatedAt = new Date().toISOString();
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('services')
      .update({ ...patch, updated_at: updatedAt })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as MonitoredService | null) ?? null;
  }
  const store = readLocalStore();
  const idx = store.services.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  store.services[idx] = { ...store.services[idx], ...patch, updated_at: updatedAt };
  writeLocalStore(store);
  return store.services[idx];
}

export async function getSops(): Promise<SopRunbook[]> {
  const sb = getSupabase();
  if (sb) {
    await ensureSupabaseSeeded(sb);
    const { data, error } = await sb
      .from('sops')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as SopRunbook[];
  }
  return readLocalStore().sops;
}

export async function insertSop(sop: SopRunbook): Promise<SopRunbook> {
  const sb = getSupabase();
  if (sb) {
    await ensureSupabaseSeeded(sb);
    const { data, error } = await sb.from('sops').insert(sop).select('*').single();
    if (error) throw new Error(error.message);
    return data as SopRunbook;
  }
  const store = readLocalStore();
  store.sops.unshift(sop);
  writeLocalStore(store);
  return sop;
}

export async function getTickets(limit = 50): Promise<IncidentTicket[]> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('tickets')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []) as IncidentTicket[];
  }
  return [...readLocalStore().tickets]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, limit);
}

export async function getTicketById(id: string): Promise<IncidentTicket | null> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb.from('tickets').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as IncidentTicket | null) ?? null;
  }
  return readLocalStore().tickets.find((t) => t.id === id) ?? null;
}

export async function findActiveTicketBySignature(
  serviceId: string,
  errorSignature: string
): Promise<IncidentTicket | null> {
  const activeStatuses = ['OPEN', 'ANALYZING', 'SOP_RETRIEVED', 'PENDING_APPROVAL', 'REMEDIATING'];
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('tickets')
      .select('*')
      .eq('service_id', serviceId)
      .eq('error_signature', errorSignature)
      .in('status', activeStatuses)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as IncidentTicket | null) ?? null;
  }
  return (
    readLocalStore().tickets.find(
      (t) =>
        t.service_id === serviceId &&
        t.error_signature === errorSignature &&
        activeStatuses.includes(t.status)
    ) ?? null
  );
}

export async function generateNextTicketNumber(): Promise<string> {
  const sb = getSupabase();
  if (sb) {
    const { count } = await sb.from('tickets').select('id', { count: 'exact', head: true });
    return `INC-${1001 + (count ?? 0)}`;
  }
  const store = readLocalStore();
  const num = `INC-${store.nextTicketSeq}`;
  store.nextTicketSeq += 1;
  writeLocalStore(store);
  return num;
}

export async function createTicket(ticket: IncidentTicket): Promise<IncidentTicket> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb.from('tickets').insert(ticket).select('*').single();
    if (error) throw new Error(error.message);
    return data as IncidentTicket;
  }
  const store = readLocalStore();
  store.tickets.unshift(ticket);
  writeLocalStore(store);
  return ticket;
}

export async function updateTicket(
  id: string,
  patch: Partial<IncidentTicket>
): Promise<IncidentTicket | null> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('tickets')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as IncidentTicket | null) ?? null;
  }
  const store = readLocalStore();
  const idx = store.tickets.findIndex((t) => t.id === id);
  if (idx === -1) return null;
  store.tickets[idx] = { ...store.tickets[idx], ...patch };
  writeLocalStore(store);
  return store.tickets[idx];
}

export async function appendAuditLog(entry: {
  ticket_id: string | null;
  actor: string;
  action_type: string;
  summary: string;
  metadata?: Record<string, unknown>;
}): Promise<AuditLogEntry> {
  const createdAt = new Date().toISOString();
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('audit_logs')
      .insert({
        ticket_id: entry.ticket_id,
        actor: entry.actor,
        action_type: entry.action_type,
        summary: entry.summary,
        metadata: entry.metadata ?? {},
        created_at: createdAt,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data as AuditLogEntry;
  }
  const store = readLocalStore();
  const record: AuditLogEntry = {
    id: store.nextAuditId++,
    ticket_id: entry.ticket_id,
    actor: entry.actor,
    action_type: entry.action_type,
    summary: entry.summary,
    metadata: entry.metadata ?? {},
    created_at: createdAt,
  };
  store.auditLogs.unshift(record);
  if (store.auditLogs.length > 250) {
    store.auditLogs = store.auditLogs.slice(0, 250);
  }
  writeLocalStore(store);
  return record;
}

export async function getAuditLogs(limit = 100): Promise<AuditLogEntry[]> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []) as AuditLogEntry[];
  }
  return readLocalStore().auditLogs.slice(0, limit);
}

export async function recordApiUsage(entry: {
  model: string;
  agent_name: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  key_slot: string;
  status_code: number;
  latency_ms: number;
}): Promise<void> {
  const createdAt = new Date().toISOString();
  const sb = getSupabase();
  if (sb) {
    await sb.from('api_usage_logs').insert({ ...entry, created_at: createdAt });
    return;
  }
  const store = readLocalStore();
  store.apiUsageLogs.unshift({
    id: store.nextUsageId++,
    ...entry,
    created_at: createdAt,
  });
  if (store.apiUsageLogs.length > 200) {
    store.apiUsageLogs = store.apiUsageLogs.slice(0, 200);
  }
  writeLocalStore(store);
}

export async function getUsageSummary(): Promise<UsageMetricsSummary> {
  const supabaseConfigured = isSupabaseConfigured();
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const backupKeyConfigured = Boolean(process.env.GEMINI_API_KEY_BACKUP?.trim());
  const now = Date.now();
  const oneMinuteAgo = now - 60_000;
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const dayMs = startOfDay.getTime();
  const dbLimitBytes = 500 * 1024 * 1024;

  const sb = getSupabase();
  if (sb) {
    const { data: logs, error } = await sb
      .from('api_usage_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    const rows = logs ?? [];

    let dbSizeBytes: number | null = null;
    try {
      const { data: sizeData } = await sb.rpc('get_db_size_bytes');
      if (typeof sizeData === 'number') {
        dbSizeBytes = sizeData;
      } else if (typeof sizeData === 'string') {
        dbSizeBytes = Number(sizeData) || null;
      }
    } catch {
      dbSizeBytes = null;
    }

    return {
      storageMode: 'supabase',
      supabaseConfigured,
      geminiConfigured,
      backupKeyConfigured,
      totalCalls: rows.length,
      callsLastMinute: rows.filter((r) => new Date(r.created_at).getTime() >= oneMinuteAgo).length,
      callsToday: rows.filter((r) => new Date(r.created_at).getTime() >= dayMs).length,
      totalInputTokens: rows.reduce((sum, r) => sum + (Number(r.input_tokens) || 0), 0),
      totalOutputTokens: rows.reduce((sum, r) => sum + (Number(r.output_tokens) || 0), 0),
      totalTokens: rows.reduce((sum, r) => sum + (Number(r.total_tokens) || 0), 0),
      rateLimitHits: rows.filter((r) => r.status_code === 429).length,
      dbSizeBytes,
      dbLimitBytes,
      recentCalls: rows.slice(0, 20),
    };
  }

  const rows = readLocalStore().apiUsageLogs;
  let localBytes: number | null = null;
  try {
    if (fs.existsSync(STORE_FILE)) {
      localBytes = fs.statSync(STORE_FILE).size;
    }
  } catch {
    localBytes = null;
  }

  return {
    storageMode: 'local',
    supabaseConfigured,
    geminiConfigured,
    backupKeyConfigured,
    totalCalls: rows.length,
    callsLastMinute: rows.filter((r) => new Date(r.created_at).getTime() >= oneMinuteAgo).length,
    callsToday: rows.filter((r) => new Date(r.created_at).getTime() >= dayMs).length,
    totalInputTokens: rows.reduce((sum, r) => sum + (r.input_tokens || 0), 0),
    totalOutputTokens: rows.reduce((sum, r) => sum + (r.output_tokens || 0), 0),
    totalTokens: rows.reduce((sum, r) => sum + (r.total_tokens || 0), 0),
    rateLimitHits: rows.filter((r) => r.status_code === 429).length,
    dbSizeBytes: localBytes,
    dbLimitBytes,
    recentCalls: rows.slice(0, 20),
  };
}

export async function resetDemoWorkspace(): Promise<void> {
  const initialServices = getInitialServices();
  const sb = getSupabase();
  if (sb) {
    await sb.from('audit_logs').delete().neq('id', -1);
    await sb.from('tickets').delete().neq('id', '');
    await sb.from('services').upsert(initialServices);
    return;
  }

  const store = readLocalStore();
  store.tickets = [];
  store.auditLogs = [];
  store.services = initialServices;
  store.nextAuditId = 1;
  store.nextTicketSeq = 1001;
  writeLocalStore(store);
}

