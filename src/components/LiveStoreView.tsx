import {
  AlertOctagon,
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShoppingBag,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import headphonesImg from '../assets/images/store_studio_headphones_1797538320502.jpg';
import keyboardImg from '../assets/images/store_mechanical_keyboard_1797538320243.jpg';
import pourOverImg from '../assets/images/store_ceramic_pour_over_1797538320729.jpg';
import type { SandboxOrder, SandboxProduct, SandboxRuntimeSnapshot } from '../types';

interface LiveStoreViewProps {
  onNavigateToTriage: (ticketId?: string) => void;
  onSyncWorkspace: () => Promise<void>;
}

const PRODUCT_IMAGES: Record<SandboxProduct['imageKey'], string> = {
  keyboard: keyboardImg,
  headphones: headphonesImg,
  pourover: pourOverImg,
};

export function LiveStoreView({ onNavigateToTriage, onSyncWorkspace }: LiveStoreViewProps) {
  const [snapshot, setSnapshot] = useState<SandboxRuntimeSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [cart, setCart] = useState<Record<string, number>>({ 'prod-kbd-65': 1 });
  const [customerName, setCustomerName] = useState('Aarav Mehta');
  const [customerEmail, setCustomerEmail] = useState('aarav@nordiccommerce.dev');
  const [checkingOut, setCheckingOut] = useState(false);
  const [faultBusy, setFaultBusy] = useState<string | null>(null);
  const [lastOrder, setLastOrder] = useState<SandboxOrder | null>(null);
  const [checkoutError, setCheckoutError] = useState<{
    httpStatus: number;
    faultCode: string;
    error: string;
    ticketNumber: string | null;
    ticketId: string | null;
    autoHealDispatched: boolean;
  } | null>(null);
  const [brokenImgIds, setBrokenImgIds] = useState<Record<string, boolean>>({});

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/sandbox/state');
      if (!res.ok) return;
      const data = (await res.json()) as SandboxRuntimeSnapshot;
      setSnapshot(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchState();
  }, [fetchState]);

  // Poll live server state every 2.5s while faulted or waiting on auto-heal
  useEffect(() => {
    if (!snapshot) return;
    if (snapshot.overallStatus === 'healthy' && !checkoutError?.autoHealDispatched) return;
    const timer = window.setInterval(() => {
      void fetchState();
      void onSyncWorkspace();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [snapshot, checkoutError, fetchState, onSyncWorkspace]);

  const adjustCart = (productId: string, delta: number) => {
    setCart((prev) => {
      const nextQty = Math.max(0, Math.min(5, (prev[productId] || 0) + delta));
      const copy = { ...prev };
      if (nextQty === 0) {
        delete copy[productId];
      } else {
        copy[productId] = nextQty;
      }
      return copy;
    });
  };

  const handleToggleAutoHeal = async () => {
    if (!snapshot) return;
    const next = !snapshot.autoHealEnabled;
    const res = await fetch('/api/sandbox/auto-heal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: next }),
    });
    if (res.ok) {
      await fetchState();
    }
  };

  const handleBreakRuntime = async (serviceId: string, faultCode: string) => {
    setFaultBusy(serviceId);
    setLastOrder(null);
    setCheckoutError(null);
    try {
      const res = await fetch('/api/sandbox/fault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceId, faultCode }),
      });
      if (res.ok) {
        await fetchState();
        await onSyncWorkspace();
      }
    } finally {
      setFaultBusy(null);
    }
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) return;
    const items = Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([productId, quantity]) => ({ productId, quantity }));
    if (items.length === 0) return;

    setCheckingOut(true);
    setLastOrder(null);
    setCheckoutError(null);
    try {
      const res = await fetch('/api/sandbox/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerName, customerEmail, items }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        order?: SandboxOrder;
        httpStatus?: number;
        faultCode?: string;
        error?: string;
        ticketNumber?: string | null;
        ticketId?: string | null;
        autoHealDispatched?: boolean;
        snapshot?: SandboxRuntimeSnapshot;
      };

      if (data.snapshot) setSnapshot(data.snapshot);

      if (res.ok && data.ok && data.order) {
        setLastOrder(data.order);
      } else {
        setCheckoutError({
          httpStatus: data.httpStatus ?? res.status,
          faultCode: data.faultCode ?? 'ERR_CHECKOUT_FAILED',
          error: data.error ?? 'Order transaction failed.',
          ticketNumber: data.ticketNumber ?? null,
          ticketId: data.ticketId ?? null,
          autoHealDispatched: Boolean(data.autoHealDispatched),
        });
      }
      await onSyncWorkspace();
    } finally {
      setCheckingOut(false);
    }
  };

  if (loading || !snapshot) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 flex items-center justify-center gap-3 text-sm text-slate-600">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>Connecting to Live Commerce Storefront...</span>
      </div>
    );
  }

  const cartItems = Object.entries(cart)
    .map(([id, qty]) => {
      const product = snapshot.products.find((p) => p.id === id);
      return product ? { product, qty } : null;
    })
    .filter((entry): entry is { product: SandboxProduct; qty: number } => entry !== null);

  const subtotalUsd = cartItems.reduce((sum, item) => sum + item.product.priceUsd * item.qty, 0);

  return (
    <div className="space-y-6">
      {/* Storefront Header & Real Server Resource Strip */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-display font-semibold text-slate-900">
              Nordic Hardware Store · Live Production Sandbox
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Real customer checkout API monitored by ShiftLeft SDK Middleware. Break a resource below, try placing an order to observe the real HTTP failure, and watch Agents 1–3 restore it live.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => void handleToggleAutoHeal()}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                snapshot.autoHealEnabled
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'bg-slate-100 border-slate-300 text-slate-700'
              }`}
            >
              Auto-Heal SDK: {snapshot.autoHealEnabled ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={() => void fetchState()}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>

            <a
              href="/shop"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span>Open in New Tab</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {/* Live 4-Resource Runtime Telemetry Bar */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 text-xs">
          <div className="p-4">
            <div className="text-slate-500">Checkout Connection Pool</div>
            <div
              className={`mt-1 font-mono font-semibold tabular-nums ${
                snapshot.checkoutPool.activeSlots >= snapshot.checkoutPool.maxSlots
                  ? 'text-red-600'
                  : 'text-emerald-700'
              }`}
            >
              {snapshot.checkoutPool.activeSlots}/{snapshot.checkoutPool.maxSlots} slots locked
            </div>
          </div>

          <div className="p-4">
            <div className="text-slate-500">Redis Session Buffer</div>
            <div
              className={`mt-1 font-mono font-semibold tabular-nums ${
                snapshot.redisCache.usedMb >= snapshot.redisCache.maxMb * 0.9
                  ? 'text-amber-700'
                  : 'text-emerald-700'
              }`}
            >
              {snapshot.redisCache.usedMb}/{snapshot.redisCache.maxMb} MB ·{' '}
              {snapshot.redisCache.staleKeysCount} orphan keys
            </div>
          </div>

          <div className="p-4">
            <div className="text-slate-500">Order Inventory DB Lock</div>
            <div
              className={`mt-1 font-mono font-semibold tabular-nums ${
                snapshot.orderDb.locked ? 'text-red-600' : 'text-emerald-700'
              }`}
            >
              {snapshot.orderDb.locked
                ? `LOCKED by PID ${snapshot.orderDb.blockingPid}`
                : 'Clear (0 blocking PIDs)'}
            </div>
          </div>

          <div className="p-4">
            <div className="text-slate-500">Payment JWT Key Version</div>
            <div
              className={`mt-1 font-mono font-semibold tabular-nums ${
                snapshot.paymentAuth.drifted ? 'text-red-600' : 'text-emerald-700'
              }`}
            >
              {snapshot.paymentAuth.activeVersion}{' '}
              {snapshot.paymentAuth.drifted ? '(Drifted)' : '(Verified)'}
            </div>
          </div>
        </div>
      </section>

      {/* Main Storefront 2-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 8 Cols: Products + Runtime Attack Bar + HTTP Log */}
        <div className="lg:col-span-8 space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            {snapshot.products.map((product) => {
              const qtyInCart = cart[product.id] || 0;
              const imgFailed = brokenImgIds[product.id];
              return (
                <div
                  key={product.id}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
                >
                  <div className="aspect-[4/3] bg-slate-100 relative overflow-hidden">
                    {!imgFailed ? (
                      <img
                        src={PRODUCT_IMAGES[product.imageKey]}
                        alt={product.name}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenImgIds((prev) => ({ ...prev, [product.id]: true }))
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center bg-slate-100 text-slate-600">
                        <ShoppingBag className="w-6 h-6 mb-2 text-slate-400" />
                        <span className="text-xs font-medium">{product.name}</span>
                      </div>
                    )}
                  </div>

                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      <div className="text-xs text-slate-500">{product.category}</div>
                      <h2 className="text-sm font-semibold text-slate-900 mt-0.5 leading-snug">
                        {product.name}
                      </h2>
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums mt-2">
                        <span className="text-sm font-semibold text-slate-900">
                          ${product.priceUsd}
                        </span>
                        <span className="text-slate-500">{product.stock} in stock</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => adjustCart(product.id, 1)}
                      className="w-full py-2 px-3 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      {qtyInCart > 0 ? `Add Another (${qtyInCart} in Cart)` : 'Add to Cart'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Real Failure Injection Controls */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Simulate Real Production Failure on Storefront Server
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Step 1: Break one resource below. Step 2: Click Place Order on the right to see the live HTTP error and automatic ShiftLeft SDK recovery.
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={faultBusy !== null}
                onClick={() =>
                  void handleBreakRuntime('svc-checkout-gw', 'ERR_GW_504_POOL_EXHAUSTED')
                }
                className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Zap className="w-3.5 h-3.5 text-red-600" />
                <span>Exhaust Pool 504 · SAFE</span>
              </button>

              <button
                type="button"
                disabled={faultBusy !== null}
                onClick={() =>
                  void handleBreakRuntime('svc-session-redis', 'ERR_REDIS_OOM_SESSION_EVICT')
                }
                className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                <span>Leak Redis 503 · SAFE</span>
              </button>

              <button
                type="button"
                disabled={faultBusy !== null}
                onClick={() => void handleBreakRuntime('svc-order-db', 'ERR_DB_PG_DEADLOCK_004')}
                className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-red-600" />
                <span>DB Deadlock 423 · RISKY</span>
              </button>

              <button
                type="button"
                disabled={faultBusy !== null}
                onClick={() =>
                  void handleBreakRuntime('svc-payment-auth', 'ERR_AUTH_JWT_DRIFT_BYPASS')
                }
                className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-red-600" />
                <span>JWT Drift 401 · RISKY</span>
              </button>
            </div>
          </section>

          {/* Live Server HTTP Request & Middleware Log */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Live Storefront HTTP &amp; SDK Middleware Log
              </h3>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {snapshot.recentRequests.length} events
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-2 px-4">Time</th>
                    <th className="py-2 px-4">Endpoint</th>
                    <th className="py-2 px-4">HTTP</th>
                    <th className="py-2 px-4">Runtime Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {snapshot.recentRequests.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500">
                        Place an order or inject a runtime fault to observe live HTTP responses.
                      </td>
                    </tr>
                  ) : (
                    snapshot.recentRequests.slice(0, 8).map((log) => (
                      <tr key={log.id}>
                        <td className="py-2 px-4 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                          {new Date(log.timestamp).toLocaleTimeString()}
                        </td>
                        <td className="py-2 px-4 font-mono text-slate-800 whitespace-nowrap">
                          {log.method} {log.path}
                        </td>
                        <td
                          className={`py-2 px-4 font-mono font-semibold tabular-nums whitespace-nowrap ${
                            log.httpStatus < 300 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {log.httpStatus}
                        </td>
                        <td className="py-2 px-4 text-slate-700">
                          {log.message}
                          {log.autoTriggeredTicket && (
                            <span className="ml-2 text-blue-700 font-medium">
                              · SDK Ticket Dispatched
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* Right 4 Cols: Checkout Cart & Real Order / Error State */}
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-5 lg:sticky lg:top-20">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">Live Checkout</h3>
            <span
              className={`text-xs font-medium ${
                snapshot.overallStatus === 'healthy' ? 'text-emerald-700' : 'text-red-600'
              }`}
            >
              {snapshot.overallStatus === 'healthy'
                ? 'API Online (200 OK)'
                : snapshot.overallStatus === 'degraded'
                  ? 'API Degraded'
                  : 'API Failing'}
            </span>
          </div>

          {cartItems.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">Add a product from the catalog to test checkout.</p>
          ) : (
            <div className="space-y-3">
              {cartItems.map(({ product, qty }) => (
                <div key={product.id} className="flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{product.name}</div>
                    <div className="text-slate-500 font-mono tabular-nums">
                      ${product.priceUsd} each
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => adjustCart(product.id, -1)}
                      aria-label={`Decrease ${product.name} quantity`}
                      className="p-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="w-5 text-center font-mono tabular-nums">{qty}</span>
                    <button
                      type="button"
                      onClick={() => adjustCart(product.id, 1)}
                      aria-label={`Increase ${product.name} quantity`}
                      className="p-1 border border-slate-300 rounded hover:bg-slate-50"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-sm font-semibold">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums">${subtotalUsd.toLocaleString()}</span>
              </div>
            </div>
          )}

          <form onSubmit={handlePlaceOrder} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Customer Name
              </label>
              <input
                type="text"
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Customer Email
              </label>
              <input
                type="email"
                required
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <button
              type="submit"
              disabled={checkingOut || cartItems.length === 0}
              className="w-full py-2.5 px-4 text-xs font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors"
            >
              {checkingOut && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{checkingOut ? 'Processing Order...' : 'Place Order'}</span>
            </button>
          </form>

          {lastOrder && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-800">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Order {lastOrder.orderNumber} Confirmed (HTTP 201)</span>
              </div>
              <div className="text-emerald-900 font-mono tabular-nums">
                Total: ${lastOrder.totalUsd} · API Latency: {lastOrder.latencyMs}ms
              </div>
            </div>
          )}

          {checkoutError && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 space-y-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-red-800">
                <AlertOctagon className="w-4 h-4 shrink-0" />
                <span>
                  Checkout Failed · HTTP {checkoutError.httpStatus} ({checkoutError.faultCode})
                </span>
              </div>
              <p className="text-red-900 leading-relaxed">{checkoutError.error}</p>

              {snapshot.overallStatus === 'healthy' ? (
                <div className="pt-2 border-t border-red-200 text-emerald-800 font-medium">
                  ShiftLeft Agent 3 recovered the server runtime. Click Place Order again to verify 201 OK.
                </div>
              ) : (
                <div className="pt-2 border-t border-red-200 space-y-2 text-slate-800">
                  <div>
                    SDK intercepted failure
                    {checkoutError.ticketNumber ? ` -> ${checkoutError.ticketNumber}` : ''}.
                    {checkoutError.autoHealDispatched
                      ? ' Running Agents 1–3 automatically in background...'
                      : ' Open Triage Desk to inspect or approve.'}
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateToTriage(checkoutError.ticketId ?? undefined)}
                    className="w-full py-1.5 px-3 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800"
                  >
                    Open Ticket in Triage Desk
                  </button>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
