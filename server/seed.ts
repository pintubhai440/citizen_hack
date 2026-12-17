import type { FaultScenarioPreset, MonitoredService, SopRunbook } from '../src/types.ts';

export function getInitialServices(): MonitoredService[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'svc-checkout-gw',
      name: 'Checkout API Gateway',
      domain: 'Commerce',
      endpoint_url: '/api/services/svc-checkout-gw/probe',
      status: 'healthy',
      latency_ms: 19,
      error_rate: 0.02,
      downtime_cost_per_min: 12800,
      sla_minutes: 5,
      active_fault_code: null,
      active_fault_summary: null,
      last_checked_at: now,
      updated_at: now,
    },
    {
      id: 'svc-session-redis',
      name: 'Cart & Session Redis Cache',
      domain: 'Commerce',
      endpoint_url: '/api/services/svc-session-redis/probe',
      status: 'healthy',
      latency_ms: 6,
      error_rate: 0.0,
      downtime_cost_per_min: 6400,
      sla_minutes: 10,
      active_fault_code: null,
      active_fault_summary: null,
      last_checked_at: now,
      updated_at: now,
    },
    {
      id: 'svc-batch-settlement',
      name: 'Nightly Settlement Batch Worker',
      domain: 'Commerce',
      endpoint_url: '/api/services/svc-batch-settlement/probe',
      status: 'healthy',
      latency_ms: 42,
      error_rate: 0.0,
      downtime_cost_per_min: 4200,
      sla_minutes: 15,
      active_fault_code: null,
      active_fault_summary: null,
      last_checked_at: now,
      updated_at: now,
    },
    {
      id: 'svc-order-db',
      name: 'Order & Inventory PostgreSQL DB',
      domain: 'Commerce',
      endpoint_url: '/api/services/svc-order-db/probe',
      status: 'healthy',
      latency_ms: 14,
      error_rate: 0.01,
      downtime_cost_per_min: 15400,
      sla_minutes: 5,
      active_fault_code: null,
      active_fault_summary: null,
      last_checked_at: now,
      updated_at: now,
    },
    {
      id: 'svc-payment-auth',
      name: 'Payment Auth & JWT Gateway',
      domain: 'Commerce',
      endpoint_url: '/api/services/svc-payment-auth/probe',
      status: 'healthy',
      latency_ms: 17,
      error_rate: 0.0,
      downtime_cost_per_min: 15400,
      sla_minutes: 5,
      active_fault_code: null,
      active_fault_summary: null,
      last_checked_at: now,
      updated_at: now,
    },
  ];
}

export function getInitialSops(): SopRunbook[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'sop-com-01',
      sop_code: 'SOP-COM-01',
      title: 'Checkout API Gateway 504 Timeout & Upstream Pool Recovery',
      category: 'API Gateway',
      page_number: 4,
      section_ref: 'Section 3.2 — Safe Connection Pool Drain',
      risk_policy: 'SAFE',
      recommended_action_id: 'flush_gateway_pool',
      symptoms:
        'HTTP 504 Gateway Timeout, upstream timed out (110: Connection timed out), keepalive worker pool saturation > 95%, Checkout API latency spikes above 5000ms.',
      approved_steps: [
        'Drain hung upstream keepalive sockets without terminating active in-flight TLS handshakes.',
        'Reset gateway worker connection pool counters to baseline (max 256 idle sockets).',
        'Probe /healthz endpoint and confirm p95 latency returns below 50ms.',
      ],
      blast_radius: 'Low — affects only stale idle socket pool; active checkout requests continue uninterrupted.',
      rollback_plan: 'Restore previous worker pool max_keepalive=128 parameter and shift 10% canary traffic.',
      source_filename: 'Miracle_Commerce_API_Gateway_Runbook_v4.pdf',
      created_at: now,
    },
    {
      id: 'sop-com-04',
      sop_code: 'SOP-COM-04',
      title: 'Cart & Session Redis Cache Memory Saturation & OOM Eviction',
      category: 'Memory & Cache',
      page_number: 11,
      section_ref: 'Section 5.1 — Expired Session Key Purge',
      risk_policy: 'SAFE',
      recommended_action_id: 'purge_redis_eviction',
      symptoms:
        'OOM command not allowed when used memory > maxmemory, Redis key eviction storm, cart_session_ttl leak, heap utilization > 94%, session lookup failures.',
      approved_steps: [
        'Scan and purge orphaned cart_session:* keys older than TTL threshold (active scan batch 500).',
        'Trigger non-blocking memory defragmentation (MEMORY PURGE) on cache node.',
        'Verify cache hit ratio > 98% and used_memory below 65% ceiling.',
      ],
      blast_radius: 'Low — only expired/abandoned guest cart keys are reclaimed; active authenticated sessions stay intact.',
      rollback_plan: 'Re-hydrate session fallback from Order DB read-replica if cache miss rate exceeds 5%.',
      source_filename: 'Miracle_Cache_Memory_Operations_Manual.pdf',
      created_at: now,
    },
    {
      id: 'sop-bat-02',
      sop_code: 'SOP-BAT-02',
      title: 'Nightly Settlement Batch Worker Crash & Dead-Letter Replay',
      category: 'Batch Jobs',
      page_number: 7,
      section_ref: 'Section 2.4 — Idempotent Checkpoint Replay',
      risk_policy: 'SAFE',
      recommended_action_id: 'retry_batch_checkpoint',
      symptoms:
        'BatchJobFailedException, settlement-worker exit code 137, dead-letter queue overflow, ledger sync checkpoint stalled at offset, ECONNRESET on downstream SFTP.',
      approved_steps: [
        'Acquire idempotency lock on last committed settlement checkpoint offset.',
        'Re-queue failed batch chunks from dead-letter queue with exponential backoff.',
        'Confirm worker heartbeat returns healthy and queue lag drops to zero.',
      ],
      blast_radius: 'Low — idempotent ledger keys prevent duplicate settlement postings.',
      rollback_plan: 'Pause worker cron schedule and mark batch window for manual finance reconciliation.',
      source_filename: 'Miracle_Batch_Settlement_SOP_2026.pdf',
      created_at: now,
    },
    {
      id: 'sop-db-09',
      sop_code: 'SOP-DB-09',
      title: 'Order & Inventory PostgreSQL Lock Contention & Deadlock Resolution',
      category: 'Database Locks',
      page_number: 18,
      section_ref: 'Section 6.3 — Blocking PID Termination',
      risk_policy: 'RISKY',
      recommended_action_id: 'kill_blocking_db_pid',
      symptoms:
        'ERROR: deadlock detected, SQLSTATE 40P01, relation inventory_stock row-level exclusive lock held > 120s, pg_stat_activity wait_event=Lock, order checkout writes blocked.',
      approved_steps: [
        'Identify longest-running blocking backend PID holding AccessExclusiveLock on inventory_stock.',
        'Require L2/SRE human approval before calling pg_terminate_backend(pid) to abort transaction.',
        'Verify lock queue drains and order write latency normalizes below 25ms.',
      ],
      blast_radius: 'High — terminating the blocking transaction rolls back uncommitted inventory updates and requires caller retry.',
      rollback_plan: 'Re-enable statement_timeout=5000ms guardrail and replay rolled-back order events from Kafka outbox.',
      source_filename: 'Miracle_PostgreSQL_Lock_Governance_SOP.pdf',
      created_at: now,
    },
    {
      id: 'sop-sec-03',
      sop_code: 'SOP-SEC-03',
      title: 'Payment Auth Gateway JWT Validation Drift & Security Containment',
      category: 'Configuration & Auth',
      page_number: 9,
      section_ref: 'Section 4.1 — Emergency Auth Policy Rollback',
      risk_policy: 'RISKY',
      recommended_action_id: 'rollback_jwt_config',
      symptoms:
        'CRITICAL: strict JWT signature verification bypassed after dependency config reload, invalid_alg=none accepted, unauthorized token claims detected on /v2/payments/authorize.',
      approved_steps: [
        'Quarantine drifted gateway configuration revision immediately.',
        'Require human approval to roll back payment-auth-gw config to last signed immutable release and rotate signing key.',
        'Verify unsigned/tampered JWT probes return HTTP 401 Unauthorized.',
      ],
      blast_radius: 'High — rotating signing keys invalidates active payment checkout tokens for ~30 seconds.',
      rollback_plan: 'Fail over payment authorization traffic to secondary standby auth cluster (us-west-2).',
      source_filename: 'Miracle_Payment_Security_Incident_Playbook.pdf',
      created_at: now,
    },
    {
      id: 'sop-net-07',
      sop_code: 'SOP-NET-07',
      title: 'Multi-Region Edge Peering Saturation & BGP Reroute Policy',
      category: 'Network & Edge',
      page_number: 22,
      section_ref: 'Section 8.1 — Blast-Radius Containment',
      risk_policy: 'RISKY',
      recommended_action_id: 'escalate_l2',
      symptoms:
        'BGP peering link saturation > 98%, secondary transit link already degraded, automated route withdrawal risk of cascading outage across regions.',
      approved_steps: [
        'Block any automated BGP route withdrawal to avoid cascading traffic onto degraded secondary links.',
        'Escalate immediately to Network SRE bridge with traffic-shaping telemetry snapshot.',
      ],
      blast_radius: 'Critical — automated rerouting across saturated peering links risks full regional outage.',
      rollback_plan: 'Pin static edge ingress weights and enable rate-limiting on non-essential asset routes.',
      source_filename: 'Miracle_Edge_Peering_Governance_SOP.pdf',
      created_at: now,
    },
  ];
}

export const FAULT_SCENARIOS: FaultScenarioPreset[] = [
  {
    id: 'fault-checkout-504',
    serviceId: 'svc-checkout-gw',
    label: '504 Gateway Timeout',
    faultCode: 'ERR_GW_504_POOL_EXHAUSTED',
    summary: 'Upstream keepalive pool saturated; checkout requests timing out after 5000ms.',
    riskPolicy: 'SAFE',
    rawLogs: `2026-12-17T08:12:01.114Z ERROR [checkout-api-gw] upstream timed out (110: Connection timed out) while reading response header from upstream
2026-12-17T08:12:01.482Z WARN  [checkout-api-gw] worker_pool active_connections=256/256 (100% saturated), pending_queue=418
2026-12-17T08:12:02.019Z ERROR [checkout-api-gw] POST /api/v2/checkout/confirm -> HTTP 504 Gateway Timeout (latency=5012ms)
2026-12-17T08:12:02.310Z INFO  [health-probe] keepalive_sockets_hung=194, tls_handshake_ok=true`,
  },
  {
    id: 'fault-redis-oom',
    serviceId: 'svc-session-redis',
    label: 'Redis Memory Leak',
    faultCode: 'ERR_REDIS_OOM_EVICTION',
    summary: 'Orphaned guest cart keys exhausted maxmemory ceiling causing write rejections.',
    riskPolicy: 'SAFE',
    rawLogs: `2026-12-17T08:14:10.008Z ERROR [session-redis-01] OOM command not allowed when used memory > 'maxmemory' (used=3.98GB / limit=4.00GB)
2026-12-17T08:14:10.441Z WARN  [session-redis-01] keyspace prefix=cart_session:* expired_unreclaimed=412,900 keys
2026-12-17T08:14:11.102Z ERROR [cart-service] Failed to persist cart item sku=SKU-88412: ReplyError: OOM eviction storm
2026-12-17T08:14:11.890Z METRIC [session-redis-01] heap_utilization=99.5% cache_hit_ratio=61.2%`,
  },
  {
    id: 'fault-batch-fail',
    serviceId: 'svc-batch-settlement',
    label: 'Batch Job Crash',
    faultCode: 'ERR_BATCH_EXIT_137_DLQ',
    summary: 'Settlement worker died on transient SFTP reset leaving 1,420 transactions in DLQ.',
    riskPolicy: 'SAFE',
    rawLogs: `2026-12-17T08:16:40.204Z ERROR [settlement-worker] BatchJobFailedException: downstream SFTP ECONNRESET at chunk_offset=98420
2026-12-17T08:16:40.711Z ERROR [settlement-worker] Worker process exited with code 137; dead_letter_queue_depth=1420
2026-12-17T08:16:41.005Z INFO  [checkpoint-store] Last committed idempotent offset=98400 (checksum=sha256:9f2a1c)`,
  },
  {
    id: 'fault-db-lock',
    serviceId: 'svc-order-db',
    label: 'DB Connection Lock',
    faultCode: 'ERR_PG_40P01_DEADLOCK',
    summary: 'Uncommitted transaction holding AccessExclusiveLock on inventory_stock for 142s.',
    riskPolicy: 'RISKY',
    rawLogs: `2026-12-17T08:19:03.502Z ERROR [order-postgres-primary] SQLSTATE 40P01: deadlock detected while updating relation "inventory_stock"
2026-12-17T08:19:03.819Z WARN  [pg_stat_activity] blocking_pid=48219 holding AccessExclusiveLock duration=142s state='idle in transaction'
2026-12-17T08:19:04.104Z ERROR [order-service] 87 checkout transactions waiting on lock_queue_depth=87 (p99_latency=4890ms)`,
  },
  {
    id: 'fault-jwt-drift',
    serviceId: 'svc-payment-auth',
    label: 'JWT Config Drift',
    faultCode: 'ERR_AUTH_JWT_DRIFT_BYPASS',
    summary: 'Dependency reload disabled strict JWT signature check on payment authorize route.',
    riskPolicy: 'RISKY',
    rawLogs: `2026-12-17T08:21:14.091Z CRITICAL [payment-auth-gw] Security policy violation: strict JWT signature verification disabled in config rev=2026.12.17-hotfix
2026-12-17T08:21:14.332Z ALERT [waf-inspector] Token with alg=none accepted on POST /v2/payments/authorize from unverified client
2026-12-17T08:21:14.700Z WARN  [config-watcher] Drift detected against signed baseline release rev=2026.12.16-stable`,
  },
];
