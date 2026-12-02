'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCheck2,
  Search,
  ShoppingBag,
  Truck,
  X,
} from 'lucide-react';
import { DashboardNav, type DashboardStoreOption } from '@/components/dashboard/DashboardNav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import apiClient from '@/lib/api-client';
import { extractErrorMessage, formatDate, formatMoney, statusBadgeClass } from '@/lib/format';

interface OrderReceipt {
  id: string;
  fileKey: string;
  signedUrl?: string | null;
  referenceNumber: string | null;
  amountDeclared: number | null;
  reviewStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  rejectionReason: string | null;
  createdAt: string;
}

interface OrderRecord {
  id: string;
  orderNumber: string;
  checkoutChannel: 'MANUAL_PAYMENT' | 'WHATSAPP_B2B';
  status: string;
  currency: string;
  subtotal: number;
  discountTotal: number;
  shippingTotal: number;
  grandTotal: number;
  paymentMethodTitle: string | null;
  shippingZoneName: string | null;
  shippingAddressJson: Record<string, string> | null;
  carrierName: string | null;
  trackingCode: string | null;
  trackingUrl: string | null;
  customerNotes: string | null;
  createdAt: string;
  customer: {
    id: string;
    fullName: string;
    email: string;
    phone: string | null;
    customerTier: string;
  } | null;
  items: Array<{
    id: string;
    productNameSnapshot: string;
    variantTitleSnapshot: string;
    skuSnapshot: string;
    quantity: number;
    unitPriceApplied: number;
    isWholesaleTierApplied: boolean;
    lineTotal: number;
  }>;
  receipts: OrderReceipt[];
  statusHistory: Array<{
    id: string;
    fromStatus: string | null;
    toStatus: string;
    note: string | null;
    changedByActor: string;
    createdAt: string;
  }>;
}

const STATUS_FILTERS = [
  '',
  'PENDING_PAYMENT',
  'PAYMENT_UNDER_REVIEW',
  'PAYMENT_VERIFIED',
  'PREPARING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
];

export default function DashboardOrdersPage() {
  const [stores, setStores] = useState<DashboardStoreOption[]>([]);
  const [selectedSlug, setSelectedSlug] = useState('');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [rejectReason, setRejectReason] = useState('');

  // Shipping dispatch fields
  const [carrierName, setCarrierName] = useState('');
  const [trackingCode, setTrackingCode] = useState('');
  const [trackingUrl, setTrackingUrl] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadOrders = useCallback(
    async (slugOverride?: string) => {
      try {
        const storedHost =
          typeof window !== 'undefined' ? sessionStorage.getItem('x-tenant-host') : null;
        const storesRes = await apiClient.get<DashboardStoreOption[]>('/tenants');
        const activeSlug =
          slugOverride || storedHost?.split('.')[0] || storesRes.data[0]?.slug || '';
        setStores(storesRes.data);
        setSelectedSlug(activeSlug);

        if (!activeSlug) {
          setLoading(false);
          return;
        }

        const res = await apiClient.get<{ items: OrderRecord[] }>('/orders/manage', {
          headers: { 'x-tenant-slug': activeSlug },
          params: {
            status: statusFilter || undefined,
            search: search.trim() || undefined,
            limit: 50,
          },
        });
        setOrders(res.data.items ?? []);
        setError(null);
      } catch (err) {
        setError(extractErrorMessage(err, 'No se pudo cargar la bandeja de pedidos.'));
      } finally {
        setLoading(false);
      }
    },
    [statusFilter, search],
  );

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (active) await loadOrders();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadOrders]);

  const handleSelectStore = (slug: string) => {
    setSelectedSlug(slug);
    setSelectedOrder(null);
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('x-tenant-host', `${slug}.localhost:3000`);
    }
    void loadOrders(slug);
  };

  const openOrderDetail = async (orderId: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.get<OrderRecord>(`/orders/manage/${orderId}`, {
        headers: { 'x-tenant-slug': selectedSlug },
      });
      setSelectedOrder(res.data);
      setCarrierName(res.data.carrierName ?? '');
      setTrackingCode(res.data.trackingCode ?? '');
      setTrackingUrl(res.data.trackingUrl ?? '');
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo cargar el detalle del pedido.'));
    } finally {
      setBusy(false);
    }
  };

  const handleReviewReceipt = async (
    orderId: string,
    receiptId: string,
    reviewStatus: 'APPROVED' | 'REJECTED',
  ) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiClient.patch(
        `/orders/manage/${orderId}/receipts/${receiptId}/review`,
        {
          reviewStatus,
          rejectionReason:
            reviewStatus === 'REJECTED'
              ? rejectReason.trim() || 'Comprobante inválido o ilegible.'
              : undefined,
        },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setRejectReason('');
      setFeedback(
        reviewStatus === 'APPROVED'
          ? 'Comprobante aprobado: stock descontado y email enviado al comprador.'
          : 'Comprobante rechazado: el pedido volvió a pendiente y se notificó al comprador.',
      );
      await loadOrders(selectedSlug);
      await openOrderDetail(orderId);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo revisar el comprobante.'));
    } finally {
      setBusy(false);
    }
  };

  const handleTransitionStatus = async (orderId: string, status: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiClient.patch(
        `/orders/manage/${orderId}/status`,
        {
          status,
          ...(status === 'SHIPPED'
            ? {
                carrierName: carrierName.trim() || undefined,
                trackingCode: trackingCode.trim() || undefined,
                trackingUrl: trackingUrl.trim() || undefined,
              }
            : {}),
        },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setFeedback(`Pedido actualizado a estado ${status} y comprador notificado por email.`);
      await loadOrders(selectedSlug);
      await openOrderDetail(orderId);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo actualizar el estado del pedido.'));
    } finally {
      setBusy(false);
    }
  };

  const handleExpireReservations = async () => {
    if (!selectedSlug) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiClient.post<{ expiredCount: number }>(
        '/orders/manage/expire-reservations',
        {},
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setFeedback(`Barrido ejecutado: ${res.data.expiredCount} reservas expiradas liberadas.`);
      await loadOrders(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'Error al liberar reservas vencidas.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <DashboardNav
        stores={stores}
        selectedSlug={selectedSlug}
        onSelectStore={handleSelectStore}
        onRefresh={() => void loadOrders(selectedSlug)}
      />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}
        {feedback && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0" />
            <span>{feedback}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative min-w-56 flex-1 max-w-sm">
              <Search className="size-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                className="pl-9 bg-white"
                placeholder="Buscar orden, cliente o email..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
            >
              {STATUS_FILTERS.map((st) => (
                <option key={st || 'ALL'} value={st}>
                  {st || 'Todos los estados'}
                </option>
              ))}
            </select>
          </div>

          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void handleExpireReservations()}
          >
            <Clock className="size-3.5" /> Liberar reservas vencidas
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Listado de órdenes */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 h-fit">
            {loading && orders.length === 0 ? (
              <p className="p-8 text-center text-sm text-slate-500">Cargando pedidos...</p>
            ) : orders.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <ShoppingBag className="size-8 text-slate-300 mx-auto" />
                <p className="text-sm text-slate-500">No hay pedidos con este filtro aún.</p>
              </div>
            ) : (
              orders.map((ord) => (
                <button
                  key={ord.id}
                  type="button"
                  onClick={() => void openOrderDetail(ord.id)}
                  className={`w-full text-left p-4 hover:bg-slate-50 transition-colors flex flex-wrap items-center justify-between gap-3 ${
                    selectedOrder?.id === ord.id ? 'bg-indigo-50/40' : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-sm text-slate-900">
                        {ord.orderNumber}
                      </span>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${statusBadgeClass(ord.status)}`}
                      >
                        {ord.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {ord.customer?.fullName ??
                        ord.shippingAddressJson?.guestFullName ??
                        'Comprador invitado'}{' '}
                      · {ord.items.length} líneas · {ord.checkoutChannel}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-sm text-slate-900">
                      {formatMoney(ord.grandTotal, ord.currency)}
                    </p>
                    <p className="text-[11px] text-slate-400">{formatDate(ord.createdAt)}</p>
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Detalle + Validación de Comprobantes + Despacho */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 space-y-5 h-fit">
            {!selectedOrder ? (
              <p className="text-sm text-slate-500 text-center py-10">
                Selecciona una orden para revisar sus artículos, validar comprobantes privados S3 y
                cargar la guía de envío.
              </p>
            ) : (
              <>
                <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="font-mono font-bold text-base text-slate-900">
                      {selectedOrder.orderNumber}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {selectedOrder.paymentMethodTitle ?? selectedOrder.checkoutChannel} ·{' '}
                      {selectedOrder.shippingZoneName ?? 'Envío a coordinar'}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold px-2.5 py-0.5 rounded-full border ${statusBadgeClass(selectedOrder.status)}`}
                  >
                    {selectedOrder.status}
                  </span>
                </div>

                {/* Artículos */}
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase text-slate-400">Artículos</p>
                  <div className="space-y-1.5 text-xs">
                    {selectedOrder.items.map((item) => (
                      <div key={item.id} className="flex justify-between gap-2">
                        <div>
                          <span className="font-semibold text-slate-900">
                            {item.quantity}× {item.productNameSnapshot}
                          </span>{' '}
                          <span className="text-slate-500">({item.variantTitleSnapshot})</span>
                          {item.isWholesaleTierApplied && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold text-[10px]">
                              B2B
                            </span>
                          )}
                        </div>
                        <span className="font-semibold text-slate-900 whitespace-nowrap">
                          {formatMoney(item.lineTotal, selectedOrder.currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="border-t border-slate-100 pt-2 text-xs space-y-1 text-slate-600">
                    <div className="flex justify-between">
                      <span>Subtotal</span>
                      <span>{formatMoney(selectedOrder.subtotal, selectedOrder.currency)}</span>
                    </div>
                    {selectedOrder.discountTotal > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Descuento cupón</span>
                        <span>
                          -{formatMoney(selectedOrder.discountTotal, selectedOrder.currency)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Envío</span>
                      <span>
                        {selectedOrder.shippingTotal === 0
                          ? 'Gratis'
                          : formatMoney(selectedOrder.shippingTotal, selectedOrder.currency)}
                      </span>
                    </div>
                    <div className="flex justify-between font-bold text-sm text-slate-900 pt-1">
                      <span>Total</span>
                      <span>{formatMoney(selectedOrder.grandTotal, selectedOrder.currency)}</span>
                    </div>
                  </div>
                </div>

                {/* Comprobantes privados S3 */}
                <div className="space-y-2 border-t border-slate-100 pt-3">
                  <p className="text-xs font-semibold uppercase text-slate-400 flex items-center gap-1.5">
                    <FileCheck2 className="size-3.5" /> Comprobantes de pago
                  </p>
                  {selectedOrder.receipts.length === 0 ? (
                    <p className="text-xs text-slate-500">Sin comprobantes cargados.</p>
                  ) : (
                    <div className="space-y-2">
                      {selectedOrder.receipts.map((r) => (
                        <div
                          key={r.id}
                          className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-slate-700">
                              Ref: {r.referenceNumber ?? 'Sin ref.'}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full font-semibold border ${statusBadgeClass(r.reviewStatus)}`}
                            >
                              {r.reviewStatus}
                            </span>
                          </div>
                          {r.signedUrl && (
                            <a
                              href={r.signedUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-indigo-600 font-semibold hover:underline"
                            >
                              Ver archivo privado (enlace 5 min) <ExternalLink className="size-3" />
                            </a>
                          )}
                          {r.reviewStatus === 'PENDING' && (
                            <div className="space-y-2 pt-1">
                              <Input
                                placeholder="Motivo si vas a rechazar..."
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                              />
                              <div className="flex gap-2">
                                <Button
                                  size="xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReviewReceipt(selectedOrder.id, r.id, 'APPROVED')
                                  }
                                >
                                  <Check className="size-3" /> Aprobar Pago
                                </Button>
                                <Button
                                  size="xs"
                                  variant="destructive"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReviewReceipt(selectedOrder.id, r.id, 'REJECTED')
                                  }
                                >
                                  <X className="size-3" /> Rechazar
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Transiciones de Estado & Guía de Envío */}
                <div className="space-y-3 border-t border-slate-100 pt-3">
                  <p className="text-xs font-semibold uppercase text-slate-400 flex items-center gap-1.5">
                    <Truck className="size-3.5" /> Gestión de Despacho
                  </p>

                  {selectedOrder.status === 'PENDING_PAYMENT' && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void handleTransitionStatus(selectedOrder.id, 'PAYMENT_VERIFIED')
                        }
                      >
                        Confirmar pago manualmente (WhatsApp/Efectivo)
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => void handleTransitionStatus(selectedOrder.id, 'CANCELLED')}
                      >
                        Cancelar & Liberar Stock
                      </Button>
                    </div>
                  )}

                  {selectedOrder.status === 'PAYMENT_VERIFIED' && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void handleTransitionStatus(selectedOrder.id, 'PREPARING')}
                      >
                        Pasar a Preparando
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => void handleTransitionStatus(selectedOrder.id, 'CANCELLED')}
                      >
                        Cancelar & Restaurar Stock
                      </Button>
                    </div>
                  )}

                  {selectedOrder.status === 'PREPARING' && (
                    <div className="space-y-2">
                      <Input
                        placeholder="Empresa de transporte (ej. Andreani)"
                        value={carrierName}
                        onChange={(e) => setCarrierName(e.target.value)}
                      />
                      <Input
                        placeholder="Código de guía / tracking"
                        value={trackingCode}
                        onChange={(e) => setTrackingCode(e.target.value)}
                      />
                      <Input
                        placeholder="URL de seguimiento (opcional)"
                        value={trackingUrl}
                        onChange={(e) => setTrackingUrl(e.target.value)}
                      />
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void handleTransitionStatus(selectedOrder.id, 'SHIPPED')}
                      >
                        Marcar como Enviado
                      </Button>
                    </div>
                  )}

                  {selectedOrder.status === 'SHIPPED' && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleTransitionStatus(selectedOrder.id, 'DELIVERED')}
                    >
                      Confirmar Entrega (DELIVERED)
                    </Button>
                  )}
                </div>

                {/* Historial de estados */}
                <div className="space-y-1.5 border-t border-slate-100 pt-3">
                  <p className="text-xs font-semibold uppercase text-slate-400">
                    Trazabilidad de estados
                  </p>
                  <div className="space-y-1 text-xs text-slate-600">
                    {selectedOrder.statusHistory.map((h) => (
                      <div key={h.id} className="flex justify-between gap-2">
                        <span>
                          <strong>{h.toStatus}</strong>
                          {h.note ? ` — ${h.note}` : ''}
                        </span>
                        <span className="text-slate-400 shrink-0">{h.changedByActor}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
