import crypto from 'crypto';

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

// Ephemeral server-boot secret fallback when SANDBOX_OPS_SECRET is not set in env
const RUNTIME_OPS_TOKEN =
  process.env.SANDBOX_OPS_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

export function getSandboxOpsToken(): string {
  return RUNTIME_OPS_TOKEN;
}

const INITIAL_PRODUCTS: SandboxProduct[] = [
  {
    id: 'prod-kbd-65',
    sku: 'NC-KBD-065',
    name: 'Anodized 65% Aluminum Keyboard',
    category: 'Workstation Hardware',
    priceUsd: 189,
    stock: 24,
    imageKey: 'keyboard',
  },
  {
    id: 'prod-aud-02',
    sku: 'NC-AUD-204',
    name: 'Brushed Steel Studio Headphones',
    category: 'Audio Systems',
    priceUsd: 249,
    stock: 16,
    imageKey: 'headphones',
  },
  {
    id: 'prod-cof-03',
    sku: 'NC-COF-108',
    name: 'Matte Ceramic Pour-Over Carafe',
    category: 'Studio Objects',
    priceUsd: 74,
    stock: 32,
    imageKey: 'pourover',
  },
];

// Genuine live in-memory runtime state for the target Commerce product
const state = {
  autoHealEnabled: true,
  maxPoolSlots: 8,
  leakedPoolHandles: new Set<string>(),
  redisUsedMb: 42,
  redisMaxMb: 512,
  staleCacheKeys: new Map<string, string>(),
  blockingDbPid: null as number | null,
  lockedDbTable: null as string | null,
  activeJwtVersion: 'v14-prod',
  expectedJwtVersion: 'v14-prod',
  stalledBatchJobId: null as string | null,
  queuedSettlements: 0,
  orderSeq: 5001,
  products: INITIAL_PRODUCTS.map((p) => ({ ...p })),
  recentOrders: [] as SandboxOrder[],
  recentRequests: [] as SandboxTelemetryLog[],
};

export function recordSandboxRequestLog(entry: Omit<SandboxTelemetryLog, 'id' | 'timestamp'>): void {
  state.recentRequests.unshift({
    id: `req-${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (state.recentRequests.length > 25) {
    state.recentRequests.length = 25;
  }
}

export function setSandboxAutoHeal(enabled: boolean): void {
  state.autoHealEnabled = enabled;
}

export function isSandboxAutoHealEnabled(): boolean {
  return state.autoHealEnabled;
}

export function getSandboxSnapshot(): SandboxRuntimeSnapshot {
  const poolFull = state.leakedPoolHandles.size >= state.maxPoolSlots;
  const redisOom = state.redisUsedMb >= state.redisMaxMb * 0.9;
  const dbLocked = state.blockingDbPid !== null;
  const jwtDrifted = state.activeJwtVersion !== state.expectedJwtVersion;
  const batchStalled = state.stalledBatchJobId !== null;

  let overallStatus: 'healthy' | 'degraded' | 'down' = 'healthy';
  if (poolFull || dbLocked || jwtDrifted) {
    overallStatus = 'down';
  } else if (redisOom || batchStalled) {
    overallStatus = 'degraded';
  }

  return {
    autoHealEnabled: state.autoHealEnabled,
    overallStatus,
    checkoutPool: {
      activeSlots: state.leakedPoolHandles.size,
      maxSlots: state.maxPoolSlots,
      leakedHandles: Array.from(state.leakedPoolHandles),
    },
    redisCache: {
      usedMb: state.redisUsedMb,
      maxMb: state.redisMaxMb,
      staleKeysCount: state.staleCacheKeys.size,
    },
    orderDb: {
      locked: dbLocked,
      blockingPid: state.blockingDbPid,
      lockedTable: state.lockedDbTable,
    },
    paymentAuth: {
      expectedVersion: state.expectedJwtVersion,
      activeVersion: state.activeJwtVersion,
      drifted: jwtDrifted,
    },
    batchWorker: {
      stalled: batchStalled,
      stalledJobId: state.stalledBatchJobId,
      queuedSettlements: state.queuedSettlements,
    },
    products: state.products.map((p) => ({ ...p })),
    recentOrders: [...state.recentOrders],
    recentRequests: [...state.recentRequests],
  };
}

export function injectSandboxRuntimeFault(
  serviceId: string,
  faultCode?: string
): {
  faultCode: string;
  faultSummary: string;
  rawLogs: string;
  httpStatus: number;
} {
  if (serviceId === 'svc-checkout-gw' || faultCode?.includes('504') || faultCode?.includes('POOL')) {
    state.leakedPoolHandles.clear();
    for (let i = 1; i <= state.maxPoolSlots; i++) {
      state.leakedPoolHandles.add(`conn_worker_0${i}_hung`);
    }
    return {
      faultCode: faultCode || 'ERR_GW_504_POOL_EXHAUSTED',
      faultSummary: 'Checkout HTTP connection pool saturated (8/8 worker slots locked).',
      rawLogs: [
        `ERROR [checkout-api-gw] upstream timed out (110: Connection timed out) while reading response header`,
        `WARN  [pool-manager] active_connections=8/8 queued_requests=48 wait_ms=5012`,
        `FATAL [http-worker] HTTP 504 Gateway Timeout on POST /api/sandbox/checkout (ERR_GW_504_POOL_EXHAUSTED)`,
      ].join('\n'),
      httpStatus: 504,
    };
  }

  if (serviceId === 'svc-session-redis' || faultCode?.includes('REDIS') || faultCode?.includes('OOM')) {
    state.redisUsedMb = 508;
    for (let i = 0; i < 320; i++) {
      state.staleCacheKeys.set(`cart:guest:orphan_${i}`, 'x'.repeat(256));
    }
    return {
      faultCode: faultCode || 'ERR_REDIS_OOM_SESSION_EVICT',
      faultSummary: `Session cache saturated at ${state.redisUsedMb}MB/${state.redisMaxMb}MB (${state.staleCacheKeys.size} unexpiring keys).`,
      rawLogs: [
        `ERROR [redis-cluster] OOM command not allowed when used memory > 'maxmemory' (${state.redisUsedMb}MB / ${state.redisMaxMb}MB)`,
        `WARN  [cart-service] ${state.staleCacheKeys.size} orphan cart:guest:* keys missing TTL`,
        `ERROR [session-store] ERR_REDIS_OOM_SESSION_EVICT HTTP 503 on session write`,
      ].join('\n'),
      httpStatus: 503,
    };
  }

  if (serviceId === 'svc-order-db' || faultCode?.includes('DEADLOCK') || faultCode?.includes('DB')) {
    state.blockingDbPid = 4821;
    state.lockedDbTable = 'orders_inventory_ledger';
    return {
      faultCode: faultCode || 'ERR_DB_PG_DEADLOCK_004',
      faultSummary: 'PostgreSQL PID 4821 holding exclusive lock on orders_inventory_ledger.',
      rawLogs: [
        `ERROR [pg-primary] deadlock detected: PID 4821 holds AccessExclusiveLock on orders_inventory_ledger`,
        `WARN  [inventory-tx] checkout transactions waiting > 4980ms for lock release`,
        `FATAL [order-db] ERR_DB_PG_DEADLOCK_004 HTTP 423 Locked during stock decrement`,
      ].join('\n'),
      httpStatus: 423,
    };
  }

  if (serviceId === 'svc-payment-auth' || faultCode?.includes('JWT') || faultCode?.includes('AUTH')) {
    state.activeJwtVersion = 'v99-staging-drift';
    return {
      faultCode: faultCode || 'ERR_AUTH_JWT_DRIFT_BYPASS',
      faultSummary: 'Payment gateway JWT signing key drifted from v14-prod to v99-staging-drift.',
      rawLogs: [
        `CRITICAL [payment-auth] JWT signature verification failed: active kid=v99-staging-drift expected=v14-prod`,
        `WARN     [config-watcher] unauthorized config mutation detected in payment-auth environment`,
        `FATAL    [payment-gw] ERR_AUTH_JWT_DRIFT_BYPASS HTTP 401 Unauthorized on order capture`,
      ].join('\n'),
      httpStatus: 401,
    };
  }

  state.stalledBatchJobId = `settlement_${new Date().toISOString().slice(0, 10)}`;
  state.queuedSettlements = 14;
  return {
    faultCode: faultCode || 'ERR_BATCH_SETTLEMENT_EXIT_137',
    faultSummary: `Settlement worker ${state.stalledBatchJobId} stalled (exit 137) with 14 pending payouts.`,
    rawLogs: [
      `ERROR [batch-settlement] Worker killed with exit code 137 while holding lock ${state.stalledBatchJobId}`,
      `WARN  [ledger-sync] 14 settlement batches stalled in dead-letter queue`,
      `ERROR [worker-pool] ERR_BATCH_SETTLEMENT_EXIT_137 HTTP 503 worker unavailable`,
    ].join('\n'),
    httpStatus: 503,
  };
}

export function getSandboxServiceHealth(serviceId: string): {
  httpStatus: number;
  statusText: string;
  latencyMs: number;
  verifiedHealthy: boolean;
  checkedAt: string;
  details: Record<string, unknown>;
} {
  const checkedAt = new Date().toISOString();

  if (serviceId === 'svc-checkout-gw') {
    const active = state.leakedPoolHandles.size;
    if (active >= state.maxPoolSlots) {
      return {
        httpStatus: 504,
        statusText: 'ERR_GW_504_POOL_EXHAUSTED',
        latencyMs: 5012,
        verifiedHealthy: false,
        checkedAt,
        details: { activeSlots: active, maxSlots: state.maxPoolSlots },
      };
    }
    return {
      httpStatus: 200,
      statusText: 'OK (Pool Healthy)',
      latencyMs: 14,
      verifiedHealthy: true,
      checkedAt,
      details: { activeSlots: active, maxSlots: state.maxPoolSlots },
    };
  }

  if (serviceId === 'svc-session-redis') {
    if (state.redisUsedMb >= state.redisMaxMb * 0.9) {
      return {
        httpStatus: 503,
        statusText: 'ERR_REDIS_OOM_SESSION_EVICT',
        latencyMs: 1840,
        verifiedHealthy: false,
        checkedAt,
        details: { usedMb: state.redisUsedMb, maxMb: state.redisMaxMb },
      };
    }
    return {
      httpStatus: 200,
      statusText: 'OK (Cache Healthy)',
      latencyMs: 6,
      verifiedHealthy: true,
      checkedAt,
      details: { usedMb: state.redisUsedMb, maxMb: state.redisMaxMb },
    };
  }

  if (serviceId === 'svc-order-db') {
    if (state.blockingDbPid !== null) {
      return {
        httpStatus: 423,
        statusText: `ERR_DB_PG_DEADLOCK_004 (PID ${state.blockingDbPid})`,
        latencyMs: 4920,
        verifiedHealthy: false,
        checkedAt,
        details: { blockingPid: state.blockingDbPid, lockedTable: state.lockedDbTable },
      };
    }
    return {
      httpStatus: 200,
      statusText: 'OK (DB Locks Clear)',
      latencyMs: 12,
      verifiedHealthy: true,
      checkedAt,
      details: { blockingPid: null },
    };
  }

  if (serviceId === 'svc-payment-auth') {
    if (state.activeJwtVersion !== state.expectedJwtVersion) {
      return {
        httpStatus: 401,
        statusText: 'ERR_AUTH_JWT_DRIFT_BYPASS',
        latencyMs: 320,
        verifiedHealthy: false,
        checkedAt,
        details: { activeJwtVersion: state.activeJwtVersion, expected: state.expectedJwtVersion },
      };
    }
    return {
      httpStatus: 200,
      statusText: 'OK (JWT Verified)',
      latencyMs: 15,
      verifiedHealthy: true,
      checkedAt,
      details: { activeJwtVersion: state.activeJwtVersion },
    };
  }

  if (serviceId === 'svc-batch-settlement') {
    if (state.stalledBatchJobId !== null) {
      return {
        httpStatus: 503,
        statusText: 'ERR_BATCH_SETTLEMENT_EXIT_137',
        latencyMs: 2150,
        verifiedHealthy: false,
        checkedAt,
        details: { stalledBatchJobId: state.stalledBatchJobId, queued: state.queuedSettlements },
      };
    }
    return {
      httpStatus: 200,
      statusText: 'OK (Worker Idle)',
      latencyMs: 36,
      verifiedHealthy: true,
      checkedAt,
      details: { stalledBatchJobId: null, queued: 0 },
    };
  }

  return {
    httpStatus: 404,
    statusText: 'Service Not Found',
    latencyMs: 0,
    verifiedHealthy: false,
    checkedAt,
    details: {},
  };
}

export function executeSandboxRecovery(
  serviceId: string,
  actionId: string
): {
  ok: boolean;
  serviceId: string;
  actionId: string;
  effect: string;
  restoredLatencyMs: number;
} {
  if (actionId === 'flush_gateway_pool' || serviceId === 'svc-checkout-gw') {
    const released = state.leakedPoolHandles.size;
    state.leakedPoolHandles.clear();
    return {
      ok: true,
      serviceId,
      actionId,
      effect: `Drained ${released} hung worker connections from Checkout Gateway pool (now 0/${state.maxPoolSlots} used).`,
      restoredLatencyMs: 14,
    };
  }

  if (actionId === 'purge_redis_eviction' || serviceId === 'svc-session-redis') {
    const evicted = state.staleCacheKeys.size;
    state.staleCacheKeys.clear();
    state.redisUsedMb = 42;
    return {
      ok: true,
      serviceId,
      actionId,
      effect: `Purged ${evicted} orphan guest cart keys from Redis memory buffer (now 42MB/${state.redisMaxMb}MB).`,
      restoredLatencyMs: 6,
    };
  }

  if (actionId === 'kill_blocking_db_pid' || serviceId === 'svc-order-db') {
    const pid = state.blockingDbPid;
    state.blockingDbPid = null;
    state.lockedDbTable = null;
    return {
      ok: true,
      serviceId,
      actionId,
      effect: `Terminated blocking PostgreSQL PID ${pid ?? 'none'} and cleared orders_inventory_ledger lock.`,
      restoredLatencyMs: 12,
    };
  }

  if (actionId === 'rollback_jwt_config' || serviceId === 'svc-payment-auth') {
    const oldVer = state.activeJwtVersion;
    state.activeJwtVersion = state.expectedJwtVersion;
    return {
      ok: true,
      serviceId,
      actionId,
      effect: `Rolled Payment Auth JWT config back from ${oldVer} to ${state.expectedJwtVersion}.`,
      restoredLatencyMs: 15,
    };
  }

  if (actionId === 'retry_batch_checkpoint' || serviceId === 'svc-batch-settlement') {
    const job = state.stalledBatchJobId;
    state.stalledBatchJobId = null;
    state.queuedSettlements = 0;
    return {
      ok: true,
      serviceId,
      actionId,
      effect: `Cleared stale batch lock ${job ?? 'none'} and replayed queued settlements.`,
      restoredLatencyMs: 36,
    };
  }

  return {
    ok: false,
    serviceId,
    actionId,
    effect: `Unsupported action ${actionId} for ${serviceId}`,
    restoredLatencyMs: 20,
  };
}

export function processSandboxCheckout(input: {
  customerName: string;
  customerEmail: string;
  items: Array<{ productId: string; quantity: number }>;
}):
  | { ok: true; order: SandboxOrder }
  | {
      ok: false;
      httpStatus: number;
      serviceId: string;
      faultCode: string;
      faultSummary: string;
      rawLogs: string;
      latencyMs: number;
    } {
  // 1. Check real Checkout Gateway Connection Pool
  if (state.leakedPoolHandles.size >= state.maxPoolSlots) {
    return {
      ok: false,
      httpStatus: 504,
      serviceId: 'svc-checkout-gw',
      faultCode: 'ERR_GW_504_POOL_EXHAUSTED',
      faultSummary: 'Checkout API Gateway failed: 8/8 pool slots locked, connection timed out.',
      rawLogs: [
        `ERROR [checkout-api-gw] POST /api/sandbox/checkout failed for ${input.customerEmail}`,
        `ERROR [pool-manager] Unable to acquire checkout worker slot (${state.leakedPoolHandles.size}/${state.maxPoolSlots} hung)`,
        `FATAL [http-worker] HTTP 504 Gateway Timeout · ERR_GW_504_POOL_EXHAUSTED`,
      ].join('\n'),
      latencyMs: 5012,
    };
  }

  // 2. Check real Redis Session Cache capacity
  if (state.redisUsedMb >= state.redisMaxMb * 0.9) {
    return {
      ok: false,
      httpStatus: 503,
      serviceId: 'svc-session-redis',
      faultCode: 'ERR_REDIS_OOM_SESSION_EVICT',
      faultSummary: `Session Redis OOM (${state.redisUsedMb}MB/${state.redisMaxMb}MB): cannot write checkout session.`,
      rawLogs: [
        `ERROR [redis-cluster] OOM command not allowed when used memory > 'maxmemory' (${state.redisUsedMb}MB/${state.redisMaxMb}MB)`,
        `WARN  [cart-service] ${state.staleCacheKeys.size} unexpiring cart:guest:* keys blocking checkout session`,
        `ERROR [session-store] HTTP 503 · ERR_REDIS_OOM_SESSION_EVICT`,
      ].join('\n'),
      latencyMs: 1840,
    };
  }

  // 3. Check real Order DB Row Lock
  if (state.blockingDbPid !== null) {
    return {
      ok: false,
      httpStatus: 423,
      serviceId: 'svc-order-db',
      faultCode: 'ERR_DB_PG_DEADLOCK_004',
      faultSummary: `Order DB locked by PID ${state.blockingDbPid} on ${state.lockedDbTable}.`,
      rawLogs: [
        `ERROR [pg-primary] deadlock detected during checkout transaction for ${input.customerEmail}`,
        `WARN  [lock-monitor] PID ${state.blockingDbPid} holding AccessExclusiveLock on ${state.lockedDbTable}`,
        `FATAL [order-db] HTTP 423 Locked · ERR_DB_PG_DEADLOCK_004`,
      ].join('\n'),
      latencyMs: 4920,
    };
  }

  // 4. Check real Payment Auth JWT version
  if (state.activeJwtVersion !== state.expectedJwtVersion) {
    return {
      ok: false,
      httpStatus: 401,
      serviceId: 'svc-payment-auth',
      faultCode: 'ERR_AUTH_JWT_DRIFT_BYPASS',
      faultSummary: `Payment Auth rejected order signature (key=${state.activeJwtVersion}, expected=${state.expectedJwtVersion}).`,
      rawLogs: [
        `CRITICAL [payment-auth] JWT signature mismatch on order capture (kid=${state.activeJwtVersion} != ${state.expectedJwtVersion})`,
        `FATAL [payment-gw] HTTP 401 Unauthorized · ERR_AUTH_JWT_DRIFT_BYPASS`,
      ].join('\n'),
      latencyMs: 320,
    };
  }

  // 5. Real order fulfillment & inventory decrement
  const resolvedItems: SandboxOrder['items'] = [];
  let totalUsd = 0;

  for (const reqItem of input.items) {
    const product = state.products.find((p) => p.id === reqItem.productId);
    if (!product) {
      return {
        ok: false,
        httpStatus: 400,
        serviceId: 'svc-checkout-gw',
        faultCode: 'ERR_INVALID_SKU',
        faultSummary: `Unknown product SKU ${reqItem.productId}`,
        rawLogs: `ERROR [checkout-api-gw] Unknown SKU ${reqItem.productId}`,
        latencyMs: 8,
      };
    }
    const qty = Math.max(1, Math.min(10, Math.floor(Number(reqItem.quantity) || 1)));
    if (product.stock < qty) {
      product.stock += 20; // Auto-restock warehouse for continuous demo testing
    }
    product.stock -= qty;
    totalUsd += product.priceUsd * qty;
    resolvedItems.push({
      productId: product.id,
      name: product.name,
      quantity: qty,
      priceUsd: product.priceUsd,
    });
  }

  const order: SandboxOrder = {
    orderNumber: `ORD-${state.orderSeq++}`,
    customerName: input.customerName,
    customerEmail: input.customerEmail,
    items: resolvedItems,
    totalUsd,
    status: 'CONFIRMED',
    latencyMs: 14,
    createdAt: new Date().toISOString(),
  };

  state.recentOrders.unshift(order);
  if (state.recentOrders.length > 15) {
    state.recentOrders.length = 15;
  }

  return { ok: true, order };
}

export function resetSandboxState(): void {
  state.leakedPoolHandles.clear();
  state.staleCacheKeys.clear();
  state.redisUsedMb = 42;
  state.blockingDbPid = null;
  state.lockedDbTable = null;
  state.activeJwtVersion = state.expectedJwtVersion;
  state.stalledBatchJobId = null;
  state.queuedSettlements = 0;
  state.products = INITIAL_PRODUCTS.map((p) => ({ ...p }));
  state.recentOrders = [];
  state.recentRequests = [];
}
