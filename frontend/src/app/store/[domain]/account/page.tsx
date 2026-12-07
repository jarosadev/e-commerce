'use client';

import { Suspense, use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Heart,
  MapPin,
  Package,
  Plus,
  Star,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import apiClient from '@/lib/api-client';
import { extractErrorMessage, formatDate, formatMoney, statusBadgeClass } from '@/lib/format';
import { uploadFileViaPresignedUrl } from '@/lib/storage-upload';

interface BuyerOrder {
  id: string;
  orderNumber: string;
  status: string;
  currency: string;
  grandTotal: number;
  carrierName: string | null;
  trackingCode: string | null;
  trackingUrl: string | null;
  createdAt: string;
  items: Array<{
    id: string;
    productNameSnapshot: string;
    variantTitleSnapshot: string;
    quantity: number;
    lineTotal: number;
  }>;
}

interface BuyerAddress {
  id: string;
  label: string;
  recipientName: string;
  phone: string;
  city: string;
  stateProvince: string;
  country: string;
  streetLine1: string;
  isDefault: boolean;
}

interface BuyerWishlistItem {
  id: string;
  productId: string;
  product: {
    id: string;
    slug: string;
    name: string;
    lowestRetailPrice: number;
    lowestWholesalePrice: number | null;
    inStock: boolean;
  };
}

interface EligibleReviewItem {
  orderId: string;
  orderNumber: string;
  productId: string;
  productName: string;
}

function StoreBuyerAccountContent({
  params,
}: {
  params: Promise<{ domain: string }>;
}) {
  const { domain } = use(params);
  const [authenticated, setAuthenticated] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');

  const [orders, setOrders] = useState<BuyerOrder[]>([]);
  const [addresses, setAddresses] = useState<BuyerAddress[]>([]);
  const [wishlist, setWishlist] = useState<BuyerWishlistItem[]>([]);
  const [eligibleReviews, setEligibleReviews] = useState<EligibleReviewItem[]>([]);
  const [reviewRatings, setReviewRatings] = useState<Record<string, number>>({});
  const [reviewComments, setReviewComments] = useState<Record<string, string>>({});

  // New Address form
  const [addrLabel, setAddrLabel] = useState('Casa');
  const [addrRecipient, setAddrRecipient] = useState('');
  const [addrPhone, setAddrPhone] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrStreet, setAddrStreet] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadAccountData = useCallback(async () => {
    try {
      const headers = { 'x-tenant-slug': domain };
      const [ordersRes, addrRes, wishlistRes, eligibleRes] = await Promise.all([
        apiClient.get<BuyerOrder[]>('/orders/my', { headers }),
        apiClient.get<BuyerAddress[]>('/orders/my-addresses', { headers }),
        apiClient.get<BuyerWishlistItem[]>('/wishlist', { headers }),
        apiClient.get<EligibleReviewItem[]>('/reviews/eligible', { headers }),
      ]);
      setAuthenticated(true);
      setOrders(ordersRes.data);
      setAddresses(addrRes.data);
      setWishlist(wishlistRes.data);
      setEligibleReviews(eligibleRes.data);
      setError(null);
    } catch {
      setAuthenticated(false);
    } finally {
      setLoading(false);
    }
  }, [domain]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (active) await loadAccountData();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadAccountData]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFeedback(null);
    const guestToken =
      typeof window !== 'undefined' ? localStorage.getItem(`guest_cart_${domain}`) : null;
    try {
      if (authMode === 'login') {
        await apiClient.post(
          '/auth/store/login',
          { email, password, ...(guestToken ? { guestToken } : {}) },
          { headers: { 'x-tenant-slug': domain } },
        );
      } else {
        await apiClient.post(
          '/auth/store/register',
          { fullName, email, password },
          { headers: { 'x-tenant-slug': domain } },
        );
        setFeedback('Cuenta creada. Inicia sesión con tu email o verifica tu correo OTP.');
        setAuthMode('login');
        setBusy(false);
        return;
      }
      await loadAccountData();
    } catch (err) {
      setError(extractErrorMessage(err, 'Credenciales inválidas o error de registro.'));
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleStoreLogin = () => {
    const returnUrl = encodeURIComponent(`${window.location.origin}/store/${domain}/account`);
    window.location.href = `http://localhost:4000/api/v1/auth/google/start?scope=store&tenantSlug=${encodeURIComponent(domain)}&returnUrl=${returnUrl}`;
  };

  const handleUploadReceipt = async (orderId: string, file: File) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const uploaded = await uploadFileViaPresignedUrl(domain, 'receipt', file);
      await apiClient.post(
        `/orders/${orderId}/receipts`,
        { fileKey: uploaded.objectKey },
        { headers: { 'x-tenant-slug': domain } },
      );
      setFeedback('Comprobante enviado correctamente. El vendedor lo revisará pronto.');
      await loadAccountData();
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo subir el comprobante.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveWishlist = async (productId: string) => {
    setBusy(true);
    try {
      await apiClient.delete(`/wishlist/${productId}`, { headers: { 'x-tenant-slug': domain } });
      await loadAccountData();
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo quitar de favoritos.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitReview = async (item: EligibleReviewItem) => {
    const key = `${item.orderId}:${item.productId}`;
    const rating = reviewRatings[key] ?? 5;
    const comment = reviewComments[key] ?? '';
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiClient.post(
        '/reviews',
        {
          orderId: item.orderId,
          productId: item.productId,
          rating,
          comment: comment.trim() || undefined,
        },
        { headers: { 'x-tenant-slug': domain } },
      );
      setFeedback(`¡Gracias! Publicaste tu reseña verificada para ${item.productName}.`);
      await loadAccountData();
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo publicar la reseña.'));
    } finally {
      setBusy(false);
    }
  };

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiClient.post(
        '/orders/my-addresses',
        {
          label: addrLabel,
          recipientName: addrRecipient,
          phone: addrPhone,
          country: 'Argentina',
          stateProvince: addrCity,
          city: addrCity,
          streetLine1: addrStreet,
        },
        { headers: { 'x-tenant-slug': domain } },
      );
      setAddrRecipient('');
      setAddrPhone('');
      setAddrCity('');
      setAddrStreet('');
      setFeedback('Dirección guardada.');
      await loadAccountData();
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo guardar la dirección.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAddress = async (id: string) => {
    setBusy(true);
    try {
      await apiClient.delete(`/orders/my-addresses/${id}`, {
        headers: { 'x-tenant-slug': domain },
      });
      await loadAccountData();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <Link
            href={`/store/${domain}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 mb-2"
          >
            <ArrowLeft className="size-3.5" /> Volver a la tienda
          </Link>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <User className="size-6 text-indigo-600" /> Mi Cuenta de Comprador
          </h1>
        </div>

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

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
            Cargando tu cuenta...
          </div>
        ) : !authenticated ? (
          <div className="max-w-md mx-auto bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-sm">
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={authMode === 'login' ? 'default' : 'outline'}
                className="flex-1"
                onClick={() => setAuthMode('login')}
              >
                Iniciar Sesión
              </Button>
              <Button
                type="button"
                size="sm"
                variant={authMode === 'register' ? 'default' : 'outline'}
                className="flex-1"
                onClick={() => setAuthMode('register')}
              >
                Registrarme
              </Button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-3">
              {authMode === 'register' && (
                <Input
                  required
                  placeholder="Nombre completo"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              )}
              <Input
                type="email"
                required
                placeholder="Tu correo electrónico"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Input
                type="password"
                required
                placeholder="Contraseña"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button type="submit" disabled={busy} className="w-full h-10">
                {authMode === 'login' ? 'Ingresar y sincronizar carrito' : 'Crear cuenta'}
              </Button>
            </form>

            <Button
              type="button"
              variant="outline"
              onClick={handleGoogleStoreLogin}
              className="w-full h-10"
            >
              Continuar con Google
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Mis Pedidos */}
            <div className="lg:col-span-7 space-y-4">
              <h2 className="font-bold text-slate-900 flex items-center gap-2">
                <Package className="size-4 text-indigo-600" /> Mis Pedidos ({orders.length})
              </h2>
              {orders.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
                  Aún no realizaste pedidos en esta tienda.
                </div>
              ) : (
                orders.map((ord) => (
                  <div
                    key={ord.id}
                    className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-bold text-sm text-slate-900">
                          {ord.orderNumber}
                        </span>
                        <span className="text-xs text-slate-400 ml-2">
                          {formatDate(ord.createdAt)}
                        </span>
                      </div>
                      <span
                        className={`text-xs font-semibold px-2.5 py-0.5 rounded-full border ${statusBadgeClass(ord.status)}`}
                      >
                        {ord.status}
                      </span>
                    </div>

                    <div className="space-y-1 text-xs text-slate-600">
                      {ord.items.map((item) => (
                        <div key={item.id} className="flex justify-between">
                          <span>
                            {item.quantity}× {item.productNameSnapshot} ({item.variantTitleSnapshot})
                          </span>
                          <span className="font-semibold">
                            {formatMoney(item.lineTotal, ord.currency)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <span className="font-bold text-sm text-slate-900">
                        Total: {formatMoney(ord.grandTotal, ord.currency)}
                      </span>
                      {ord.trackingCode && (
                        <span className="text-xs text-indigo-700 font-medium inline-flex items-center gap-1">
                          {ord.carrierName}: <strong>{ord.trackingCode}</strong>
                          {ord.trackingUrl && (
                            <a href={ord.trackingUrl} target="_blank" rel="noreferrer">
                              <ExternalLink className="size-3.5" />
                            </a>
                          )}
                        </span>
                      )}
                      {ord.status === 'PENDING_PAYMENT' && (
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold cursor-pointer">
                          <Upload className="size-3.5" /> Subir comprobante
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,application/pdf"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleUploadReceipt(ord.id, file);
                            }}
                          />
                        </label>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Mis Direcciones */}
            <div className="lg:col-span-5 space-y-4">
              <h2 className="font-bold text-slate-900 flex items-center gap-2">
                <MapPin className="size-4 text-emerald-600" /> Mis Direcciones ({addresses.length})
              </h2>

              <form
                onSubmit={handleAddAddress}
                className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5"
              >
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    placeholder="Etiqueta (Casa/Local)"
                    value={addrLabel}
                    onChange={(e) => setAddrLabel(e.target.value)}
                  />
                  <Input
                    required
                    placeholder="Ciudad *"
                    value={addrCity}
                    onChange={(e) => setAddrCity(e.target.value)}
                  />
                </div>
                <Input
                  required
                  placeholder="Destinatario *"
                  value={addrRecipient}
                  onChange={(e) => setAddrRecipient(e.target.value)}
                />
                <Input
                  required
                  placeholder="Teléfono *"
                  value={addrPhone}
                  onChange={(e) => setAddrPhone(e.target.value)}
                />
                <Input
                  required
                  placeholder="Dirección completa *"
                  value={addrStreet}
                  onChange={(e) => setAddrStreet(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={busy} className="w-full">
                  <Plus className="size-3.5" /> Guardar dirección
                </Button>
              </form>

              <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
                {addresses.map((a) => (
                  <div key={a.id} className="p-3.5 flex items-start justify-between gap-2 text-xs">
                    <div>
                      <p className="font-bold text-slate-900">
                        {a.label} · {a.recipientName}
                      </p>
                      <p className="text-slate-600">
                        {a.streetLine1}, {a.city}
                      </p>
                      <p className="text-slate-400">{a.phone}</p>
                    </div>
                    <Button
                      size="icon-xs"
                      variant="destructive"
                      disabled={busy}
                      onClick={() => void handleDeleteAddress(a.id)}
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                ))}
              </div>

              {/* Mis Favoritos (Wishlist) */}
              <h2 className="font-bold text-slate-900 flex items-center gap-2 pt-2">
                <Heart className="size-4 text-rose-500" /> Mis Favoritos ({wishlist.length})
              </h2>
              <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
                {wishlist.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">
                    Guarda productos con el ícono de corazón en la tienda.
                  </p>
                ) : (
                  wishlist.map((w) => (
                    <div
                      key={w.id}
                      className="p-3.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <p className="font-bold text-slate-900">{w.product.name}</p>
                        <p className="text-slate-500">
                          {formatMoney(w.product.lowestRetailPrice)}{' '}
                          {w.product.lowestWholesalePrice
                            ? `· Mayorista desde ${formatMoney(w.product.lowestWholesalePrice)}`
                            : ''}
                        </p>
                      </div>
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleRemoveWishlist(w.productId)}
                      >
                        <Trash2 className="size-3 text-rose-600" />
                      </Button>
                    </div>
                  ))
                )}
              </div>

              {/* Calificar Productos Entregados */}
              {eligibleReviews.length > 0 && (
                <>
                  <h2 className="font-bold text-slate-900 flex items-center gap-2 pt-2">
                    <Star className="size-4 text-amber-500" /> Calificar Compras Entregadas (
                    {eligibleReviews.length})
                  </h2>
                  <div className="space-y-3">
                    {eligibleReviews.map((item) => {
                      const key = `${item.orderId}:${item.productId}`;
                      const rating = reviewRatings[key] ?? 5;
                      return (
                        <div
                          key={key}
                          className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5 text-xs"
                        >
                          <div>
                            <p className="font-bold text-slate-900">{item.productName}</p>
                            <p className="text-slate-400">Pedido {item.orderNumber}</p>
                          </div>
                          <div className="flex items-center gap-1">
                            {[1, 2, 3, 4, 5].map((star) => (
                              <button
                                key={star}
                                type="button"
                                onClick={() =>
                                  setReviewRatings((prev) => ({ ...prev, [key]: star }))
                                }
                                className="p-0.5"
                              >
                                <Star
                                  className={`size-4 ${
                                    star <= rating
                                      ? 'fill-amber-400 text-amber-500'
                                      : 'text-slate-300'
                                  }`}
                                />
                              </button>
                            ))}
                          </div>
                          <Input
                            placeholder="Comenta tu experiencia (opcional)..."
                            value={reviewComments[key] ?? ''}
                            onChange={(e) =>
                              setReviewComments((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                          />
                          <Button
                            size="xs"
                            disabled={busy}
                            onClick={() => void handleSubmitReview(item)}
                            className="w-full"
                          >
                            Publicar reseña verificada
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function StoreBuyerAccountPage(props: { params: Promise<{ domain: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
          Cargando cuenta...
        </div>
      }
    >
      <StoreBuyerAccountContent params={props.params} />
    </Suspense>
  );
}
