'use client';

import { Suspense, use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CheckCircle2,
  Landmark,
  MessageCircle,
  Truck,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import apiClient from '@/lib/api-client';
import { extractErrorMessage, formatMoney } from '@/lib/format';
import { uploadFileViaPresignedUrl } from '@/lib/storage-upload';

interface StoreConfigCheckout {
  slug: string;
  name: string;
  currency: string;
  whatsappSalesNumber: string | null;
  paymentMethods: Array<{
    id: string;
    type: string;
    title: string;
    instructions: string | null;
    accountDetailsJson: Record<string, string> | null;
    requiresReceipt: boolean;
  }>;
  shippingZones: Array<{
    id: string;
    name: string;
    cities: string[];
    flatRate: number;
    freeShippingThreshold: number | null;
    isLocalPickup: boolean;
    pickupAddress: string | null;
    estimatedDays: string | null;
  }>;
}

interface CartCheckoutData {
  currency: string;
  totalUnits: number;
  subtotal: number;
  wholesaleSavings: number;
  couponCode: string | null;
  couponDiscount: number;
  estimatedTotal: number;
  items: Array<{
    id: string;
    productName: string;
    variantTitle: string;
    quantity: number;
    appliedUnitPrice: number;
    isWholesaleTierApplied: boolean;
    lineTotal: number;
  }>;
}

interface CompletedOrder {
  id: string;
  orderNumber: string;
  status: string;
  currency: string;
  grandTotal: number;
  whatsappUrl: string | null;
}

function StoreCheckoutContent({
  params,
}: {
  params: Promise<{ domain: string }>;
}) {
  const { domain } = use(params);
  const [config, setConfig] = useState<StoreConfigCheckout | null>(null);
  const [cart, setCart] = useState<CartCheckoutData | null>(null);

  const [channel, setChannel] = useState<'MANUAL_PAYMENT' | 'WHATSAPP_B2B'>('MANUAL_PAYMENT');
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [shippingZoneId, setShippingZoneId] = useState('');

  // Buyer & Address
  const [guestFullName, setGuestFullName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [country, setCountry] = useState('Argentina');
  const [stateProvince, setStateProvince] = useState('');
  const [city, setCity] = useState('');
  const [streetLine1, setStreetLine1] = useState('');
  const [customerNotes, setCustomerNotes] = useState('');

  // Optional receipt upload right at checkout
  const [receiptFileKey, setReceiptFileKey] = useState('');
  const [receiptRef, setReceiptRef] = useState('');
  const [uploadingReceipt, setUploadingReceipt] = useState(false);

  const [completedOrder, setCompletedOrder] = useState<CompletedOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getHeaders = useCallback(() => {
    const headers: Record<string, string> = { 'x-tenant-slug': domain };
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem(`guest_cart_${domain}`);
      if (token) headers['x-guest-token'] = token;
    }
    return headers;
  }, [domain]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const headers = getHeaders();
        const [cfgRes, cartRes] = await Promise.all([
          apiClient.get<StoreConfigCheckout>('/storefront/config', { headers }),
          apiClient.get<CartCheckoutData>('/cart', { headers }),
        ]);
        if (!active) return;
        setConfig(cfgRes.data);
        setCart(cartRes.data);
        if (cfgRes.data.paymentMethods[0]) setPaymentMethodId(cfgRes.data.paymentMethods[0].id);
        if (cfgRes.data.shippingZones[0]) setShippingZoneId(cfgRes.data.shippingZones[0].id);
      } catch (err) {
        if (active) setError(extractErrorMessage(err, 'No se pudo cargar el checkout.'));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [getHeaders]);

  const selectedZone = config?.shippingZones.find((z) => z.id === shippingZoneId) ?? null;
  const selectedPayment = config?.paymentMethods.find((p) => p.id === paymentMethodId) ?? null;
  const netSubtotal = cart ? Math.max(0, cart.subtotal - cart.couponDiscount) : 0;
  const shippingCost = selectedZone
    ? selectedZone.isLocalPickup ||
      (selectedZone.freeShippingThreshold !== null &&
        netSubtotal >= selectedZone.freeShippingThreshold)
      ? 0
      : selectedZone.flatRate
    : 0;
  const grandTotal = netSubtotal + shippingCost;

  const handleReceiptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingReceipt(true);
    setError(null);
    try {
      const res = await uploadFileViaPresignedUrl(domain, 'receipt', file);
      setReceiptFileKey(res.objectKey);
    } catch (err) {
      setError(
        extractErrorMessage(
          err,
          'Inicia sesión en "Mi Cuenta" para adjuntar comprobantes privados S3 o envíalo después desde tu cuenta.',
        ),
      );
    } finally {
      setUploadingReceipt(false);
    }
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiClient.post<CompletedOrder>(
        '/orders/checkout',
        {
          checkoutChannel: channel,
          paymentMethodId: channel === 'MANUAL_PAYMENT' ? paymentMethodId || undefined : undefined,
          shippingZoneId: shippingZoneId || undefined,
          shippingAddress: streetLine1.trim()
            ? {
                recipientName: guestFullName.trim() || 'Comprador',
                phone: guestPhone.trim() || 'Sin teléfono',
                country: country.trim() || 'LATAM',
                stateProvince: stateProvince.trim() || city.trim() || 'Centro',
                city: city.trim() || 'Ciudad',
                streetLine1: streetLine1.trim(),
              }
            : undefined,
          customerNotes: customerNotes.trim() || undefined,
          receiptFileKey: receiptFileKey.trim() || undefined,
          receiptReferenceNumber: receiptRef.trim() || undefined,
          guestEmail: guestEmail.trim() || undefined,
          guestFullName: guestFullName.trim() || undefined,
          guestPhone: guestPhone.trim() || undefined,
        },
        { headers: getHeaders() },
      );
      setCompletedOrder(res.data);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo confirmar tu pedido. Verifica el stock.'));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Preparando checkout...
      </div>
    );
  }

  if (completedOrder) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-5 shadow-sm">
          <CheckCircle2 className="size-14 text-emerald-600 mx-auto" />
          <div className="space-y-1">
            <h1 className="text-2xl font-bold text-slate-900">¡Pedido registrado con éxito!</h1>
            <p className="text-sm text-slate-500">
              Número de orden: <strong className="font-mono text-slate-900">{completedOrder.orderNumber}</strong>
            </p>
            <p className="text-sm font-semibold text-slate-800">
              Total: {formatMoney(completedOrder.grandTotal, completedOrder.currency)} · Estado:{' '}
              {completedOrder.status}
            </p>
          </div>

          <div className="flex flex-col gap-2.5 pt-2">
            {completedOrder.whatsappUrl && (
              <a
                href={completedOrder.whatsappUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-center gap-2 h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm"
              >
                <MessageCircle className="size-4" /> Enviar resumen del pedido por WhatsApp
              </a>
            )}
            <Link href={`/store/${domain}/account`}>
              <Button variant="outline" className="w-full h-10">
                Ver estado y seguimiento en Mi Cuenta
              </Button>
            </Link>
            <Link href={`/store/${domain}`} className="text-xs text-indigo-600 hover:underline">
              Volver al catálogo de la tienda
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <Link
            href={`/store/${domain}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 mb-2"
          >
            <ArrowLeft className="size-3.5" /> Volver a {config?.name ?? domain}
          </Link>
          <h1 className="text-2xl font-bold text-slate-900">Finalizar Compra / Pedido B2B</h1>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}

        {!cart || cart.items.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-3">
            <p className="text-sm text-slate-500">Tu carrito está vacío.</p>
            <Link href={`/store/${domain}`}>
              <Button>Explorar productos</Button>
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmitOrder} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-5">
              {/* Contacto y Dirección */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <h2 className="font-bold text-slate-900 flex items-center gap-2 text-sm">
                  <Truck className="size-4 text-indigo-600" /> 1. Datos de contacto y entrega
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    required
                    placeholder="Nombre completo *"
                    value={guestFullName}
                    onChange={(e) => setGuestFullName(e.target.value)}
                  />
                  <Input
                    type="email"
                    required
                    placeholder="Email para recibir seguimiento *"
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                  />
                  <Input
                    required
                    placeholder="Teléfono / WhatsApp *"
                    value={guestPhone}
                    onChange={(e) => setGuestPhone(e.target.value)}
                  />
                  <Input
                    placeholder="País"
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                  />
                  <Input
                    placeholder="Provincia / Estado"
                    value={stateProvince}
                    onChange={(e) => setStateProvince(e.target.value)}
                  />
                  <Input
                    placeholder="Ciudad"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                  />
                  <Input
                    className="sm:col-span-2"
                    placeholder="Dirección de entrega (Calle, número, piso)"
                    value={streetLine1}
                    onChange={(e) => setStreetLine1(e.target.value)}
                  />
                </div>

                {config && config.shippingZones.length > 0 && (
                  <div className="space-y-2 pt-2">
                    <p className="text-xs font-semibold text-slate-600">Método de envío / retiro</p>
                    <div className="space-y-2">
                      {config.shippingZones.map((zone) => {
                        const isFree =
                          zone.isLocalPickup ||
                          (zone.freeShippingThreshold !== null &&
                            netSubtotal >= zone.freeShippingThreshold);
                        return (
                          <label
                            key={zone.id}
                            className={`flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer text-xs ${
                              shippingZoneId === zone.id
                                ? 'border-indigo-600 bg-indigo-50/40'
                                : 'border-slate-200'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="shippingZone"
                                checked={shippingZoneId === zone.id}
                                onChange={() => setShippingZoneId(zone.id)}
                              />
                              <div>
                                <p className="font-semibold text-slate-900">{zone.name}</p>
                                <p className="text-slate-500">
                                  {zone.pickupAddress ?? zone.estimatedDays ?? zone.cities.join(', ')}
                                </p>
                              </div>
                            </div>
                            <span className="font-bold text-slate-900">
                              {isFree ? 'Gratis' : formatMoney(zone.flatRate, config.currency)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Canal de Checkout: Pago Manual vs WhatsApp B2B */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <h2 className="font-bold text-slate-900 text-sm">2. Forma de pago y cierre</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setChannel('MANUAL_PAYMENT')}
                    className={`p-3.5 rounded-xl border text-left space-y-1 ${
                      channel === 'MANUAL_PAYMENT'
                        ? 'border-indigo-600 bg-indigo-50/40'
                        : 'border-slate-200'
                    }`}
                  >
                    <p className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                      <Landmark className="size-4 text-indigo-600" /> Pago Manual (Transf. / QR)
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Reserva tu stock ahora y adjunta tu comprobante bancario.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setChannel('WHATSAPP_B2B')}
                    className={`p-3.5 rounded-xl border text-left space-y-1 ${
                      channel === 'WHATSAPP_B2B'
                        ? 'border-emerald-600 bg-emerald-50/40'
                        : 'border-slate-200'
                    }`}
                  >
                    <p className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                      <MessageCircle className="size-4 text-emerald-600" /> Pedido Mayorista WhatsApp
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Genera la orden formal con precios B2B y abre chat directo con el vendedor.
                    </p>
                  </button>
                </div>

                {channel === 'MANUAL_PAYMENT' && config && (
                  <div className="space-y-3 pt-2">
                    <select
                      value={paymentMethodId}
                      onChange={(e) => setPaymentMethodId(e.target.value)}
                      className="w-full h-9 rounded-lg border border-slate-200 px-3 text-sm bg-white"
                    >
                      {config.paymentMethods.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.title}
                        </option>
                      ))}
                    </select>

                    {selectedPayment && (
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs space-y-1.5">
                        {selectedPayment.instructions && (
                          <p className="text-slate-700">{selectedPayment.instructions}</p>
                        )}
                        {selectedPayment.accountDetailsJson && (
                          <div className="font-mono text-slate-800 space-y-0.5">
                            {Object.entries(selectedPayment.accountDetailsJson).map(([k, v]) => (
                              <p key={k}>
                                <strong>{k}:</strong> {v}
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <Input
                        placeholder="Nro. de operación (opcional)"
                        value={receiptRef}
                        onChange={(e) => setReceiptRef(e.target.value)}
                      />
                      <label className="inline-flex items-center justify-center gap-2 h-9 px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold cursor-pointer">
                        <Upload className="size-3.5" />
                        {uploadingReceipt
                          ? 'Subiendo...'
                          : receiptFileKey
                            ? 'Comprobante listo ✓'
                            : 'Adjuntar comprobante (opcional)'}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,application/pdf"
                          className="hidden"
                          disabled={uploadingReceipt}
                          onChange={(e) => void handleReceiptFile(e)}
                        />
                      </label>
                    </div>
                  </div>
                )}

                <Input
                  placeholder="Notas adicionales para la tienda (opcional)"
                  value={customerNotes}
                  onChange={(e) => setCustomerNotes(e.target.value)}
                />
              </div>
            </div>

            {/* Resumen derecho */}
            <div className="lg:col-span-5">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4 sticky top-8">
                <h2 className="font-bold text-slate-900">Resumen del Pedido</h2>
                <div className="space-y-2 text-xs">
                  {cart.items.map((item) => (
                    <div key={item.id} className="flex justify-between gap-2">
                      <span>
                        <strong>{item.quantity}×</strong> {item.productName} ({item.variantTitle})
                        {item.isWholesaleTierApplied && (
                          <span className="ml-1 text-emerald-700 font-semibold">[B2B]</span>
                        )}
                      </span>
                      <span className="font-semibold">
                        {formatMoney(item.lineTotal, cart.currency)}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="border-t border-slate-100 pt-3 space-y-1.5 text-xs text-slate-600">
                  {cart.wholesaleSavings > 0 && (
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Ahorro Mayorista B2B</span>
                      <span>-{formatMoney(cart.wholesaleSavings, cart.currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>{formatMoney(cart.subtotal, cart.currency)}</span>
                  </div>
                  {cart.couponDiscount > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Cupón ({cart.couponCode})</span>
                      <span>-{formatMoney(cart.couponDiscount, cart.currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Envío</span>
                    <span>
                      {shippingCost === 0 ? 'Gratis' : formatMoney(shippingCost, cart.currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-base font-extrabold text-slate-900 pt-2 border-t border-slate-200">
                    <span>Total a pagar</span>
                    <span>{formatMoney(grandTotal, cart.currency)}</span>
                  </div>
                </div>

                <Button type="submit" disabled={submitting} className="w-full h-11 font-semibold">
                  {submitting
                    ? 'Confirmando pedido y reservando stock...'
                    : channel === 'WHATSAPP_B2B'
                      ? 'Generar Pedido Mayorista & WhatsApp'
                      : 'Confirmar Pedido Ahora'}
                </Button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default function StoreCheckoutPage(props: { params: Promise<{ domain: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
          Cargando checkout...
        </div>
      }
    >
      <StoreCheckoutContent params={props.params} />
    </Suspense>
  );
}
