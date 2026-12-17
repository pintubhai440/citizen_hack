export type ServiceStatus = 'healthy' | 'degraded' | 'down';

export type RiskPolicy = 'SAFE' | 'RISKY';

export type TicketStatus =
  | 'OPEN'
  | 'ANALYZING'
  | 'SOP_RETRIEVED'
  | 'PENDING_APPROVAL'
  | 'REMEDIATING'
  | 'RESOLVED'
  | 'ESCALATED';

export type ResolutionMode = 'AUTO_HEALED' | 'HITL_APPROVED' | 'MANUAL_ESCALATED';

export interface MonitoredService {
  id: string;
  name: string;
  domain: string;
  endpoint_url: string;
  status: ServiceStatus;
  latency_ms: number;
  error_rate: number;
  downtime_cost_per_min: number;
  sla_minutes: number;
  active_fault_code: string | null;
  active_fault_summary: string | null;
  last_checked_at: string;
  updated_at: string;
}

export interface SopRunbook {
  id: string;
  sop_code: string;
  title: string;
  category: string;
  page_number: number;
  section_ref: string;
  risk_policy: RiskPolicy;
  recommended_action_id: string;
  symptoms: string;
  approved_steps: string[];
  blast_radius: string;
  rollback_plan: string;
  source_filename: string | null;
  created_at: string;
}

export interface Agent1Diagnosis {
  rootCause: string;
  errorCategory: 'api_timeout' | 'db_lock' | 'memory_leak' | 'batch_failure' | 'config_drift' | 'unknown';
  affectedComponent: string;
  severity: 'P1_CRITICAL' | 'P2_HIGH' | 'P3_MEDIUM';
  confidence: number;
  keyLogEvidence: string;
  searchKeywords: string[];
  durationMs: number;
}

export interface Agent2SopMatch {
  matched: boolean;
  sopId: string | null;
  sopCode: string | null;
  sopTitle: string | null;
  pageNumber: number | null;
  sectionRef: string | null;
  approvedSteps: string[];
  recommendedActionId: string;
  riskPolicy: RiskPolicy;
  policyRationale: string;
  blastRadius: string;
  rollbackPlan: string;
  durationMs: number;
}

export interface Agent3Remediation {
  actionId: string;
  commandSummary: string;
  executionStatus: 'AUTO_EXECUTED' | 'AWAITING_HITL_APPROVAL' | 'APPROVED_AND_EXECUTED' | 'REJECTED_ESCALATED' | 'ESCALATED_NO_SOP';
  toolCallTrace: Array<{
    toolName: string;
    arguments: Record<string, unknown>;
    result: Record<string, unknown>;
  }>;
  engineerSummary: string;
  approvedBy?: string;
  durationMs: number;
}

export interface HealthProbeResult {
  httpStatus: number;
  statusText: string;
  latencyMs: number;
  verifiedHealthy: boolean;
  checkedAt: string;
}

export interface IncidentTicket {
  id: string;
  ticket_number: string;
  service_id: string;
  service_name: string;
  status: TicketStatus;
  severity: string;
  error_signature: string;
  duplicate_count: number;
  raw_logs: string;
  sla_minutes: number;
  sla_deadline_at: string;
  resolution_seconds: number | null;
  resolution_mode: ResolutionMode | null;
  downtime_cost_per_min: number;
  agent1_diagnosis: Agent1Diagnosis | null;
  agent2_sop_match: Agent2SopMatch | null;
  agent3_remediation: Agent3Remediation | null;
  health_probe: HealthProbeResult | null;
  created_at: string;
  resolved_at: string | null;
}

export interface AuditLogEntry {
  id: number;
  ticket_id: string | null;
  actor: string;
  action_type: string;
  summary: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface UsageMetricsSummary {
  storageMode: 'supabase' | 'local';
  supabaseConfigured: boolean;
  geminiConfigured: boolean;
  backupKeyConfigured: boolean;
  totalCalls: number;
  callsLastMinute: number;
  callsToday: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  rateLimitHits: number;
  dbSizeBytes: number | null;
  dbLimitBytes: number;
  recentCalls: Array<{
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
}

export interface FaultScenarioPreset {
  id: string;
  serviceId: string;
  label: string;
  faultCode: string;
  summary: string;
  riskPolicy: RiskPolicy;
  rawLogs: string;
}

export interface SandboxProduct {
  id: string;
  sku: string;
  name: string;
  category: string;
  priceUsd: number;
  stock: number;
  imageKey: 'keyboard' | 'headphones' | 'pourover';
}

export interface SandboxOrder {
  orderNumber: string;
  customerName: string;
  customerEmail: string;
  items: Array<{ productId: string; name: string; quantity: number; priceUsd: number }>;
  totalUsd: number;
  status: 'CONFIRMED';
  latencyMs: number;
  createdAt: string;
}

export interface SandboxTelemetryLog {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  httpStatus: number;
  serviceId: string;
  faultCode: string | null;
  latencyMs: number;
  message: string;
  autoTriggeredTicket: boolean;
}

export interface SandboxRuntimeSnapshot {
  autoHealEnabled: boolean;
  overallStatus: 'healthy' | 'degraded' | 'down';
  checkoutPool: {
    activeSlots: number;
    maxSlots: number;
    leakedHandles: string[];
  };
  redisCache: {
    usedMb: number;
    maxMb: number;
    staleKeysCount: number;
  };
  orderDb: {
    locked: boolean;
    blockingPid: number | null;
    lockedTable: string | null;
  };
  paymentAuth: {
    expectedVersion: string;
    activeVersion: string;
    drifted: boolean;
  };
  batchWorker: {
    stalled: boolean;
    stalledJobId: string | null;
    queuedSettlements: number;
  };
  products: SandboxProduct[];
  recentOrders: SandboxOrder[];
  recentRequests: SandboxTelemetryLog[];
}

