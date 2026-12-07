'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  Heart,
  Layers,
  Minus,
  Package,
  Plus,
  Search,
  ShoppingCart,
  Star,
  Tag,
  Trash2,
  Truck,
  User,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import apiClient from '@/lib/api-client';
import { extractErrorMessage, formatMoney } from '@/lib/format';

export interface StorefrontConfig {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  currency: string;
  whatsappSalesNumber: string | null;
  minWholesaleAmount: number | null;
  minWholesaleQty: number | null;
  theme: {
    logoUrl: string | null;
    primaryColor: string;
    accentColor: string;
    darkModeDefault: boolean;
    heroTitle: string | null;
    heroSubtitle: string | null;
    announcementText: string | null;
  } | null;
  categories: Array<{
    id: string;
    name: string;
    slug: string;
    _count?: { products: number };
  }>;
}

export interface StorefrontProduct {
  id: string;
  name: string;
  slug: string;
  shortDescription: string | null;
  brand: string | null;
  minOrderQty: number;
  isWholesaleOnly: boolean;
  category: { id: string; name: string; slug: string } | null;
  images: Array<{ id: string; url: string; altText: string | null }>;
  variants: Array<{
    id: string;
    sku: string;
    title: string;
    retailPrice: number;
    compareAtPrice: number | null;
    availableStock: number;
  }>;
  wholesaleTiers: Array<{
    id: string;
    minQuantity: number;
    maxQuantity: number | null;
    unitPrice: number;
    label: string | null;
  }>;
  lowestRetailPrice: number;
  lowestWholesalePrice: number | null;
  ratingAvg?: number | null;
  reviewsCount?: number;
}

interface PublicReviewsResponse {
  productId: string;
  productName: string;
  averageRating: number | null;
  reviewsCount: number;
  items: Array<{
    id: string;
    rating: number;
    comment: string | null;
    authorName: string;
    verifiedPurchase: boolean;
    createdAt: string;
  }>;
}

interface HydratedCart {
  cartId: string | null;
  currency: string;
  guestToken: string | null;
  itemsCount: number;
  totalUnits: number;
  retailSubtotal: number;
  subtotal: number;
  wholesaleSavings: number;
  couponCode: string | null;
  couponDiscount: number;
  estimatedTotal: number;
  freeShippingThreshold: number | null;
  amountToFreeShipping: number | null;
  items: Array<{
    id: string;
    variantId: string;
    productId: string;
    productName: string;
    variantTitle: string;
    sku: string;
    imageUrl: string | null;
    quantity: number;
    availableStock: number;
    retailUnitPrice: number;
    appliedUnitPrice: number;
    isWholesaleTierApplied: boolean;
    wholesaleTierLabel: string | null;
    lineTotal: number;
    lineSavings: number;
    nextWholesaleTier: {
      minQuantity: number;
      unitPrice: number;
      unitsNeeded: number;
      label: string | null;
    } | null;
  }>;
}

interface StorefrontExperienceProps {
  domain: string;
  config: StorefrontConfig;
  initialProducts: StorefrontProduct[];
}

export function StorefrontExperience({
  domain,
  config,
  initialProducts,
}: StorefrontExperienceProps) {
  const [products, setProducts] = useState<StorefrontProduct[]>(initialProducts);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [sort, setSort] = useState('featured');
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const p of initialProducts) {
      if (p.variants[0]) map[p.id] = p.variants[0].id;
    }
    return map;
  });
  const [quantities, setQuantities] = useState<Record<string, number>>({});

  // Smart Cart state
  const [cart, setCart] = useState<HydratedCart | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [couponInput, setCouponInput] = useState('');
  const [wishlistIds, setWishlistIds] = useState<Set<string>>(new Set());
  const [reviewsModal, setReviewsModal] = useState<PublicReviewsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const primaryColor = config.theme?.primaryColor || '#0F172A';
  const accentColor = config.theme?.accentColor || '#4F46E5';
  const isDark = Boolean(config.theme?.darkModeDefault);

  const getGuestHeaders = useCallback(() => {
    const headers: Record<string, string> = { 'x-tenant-slug': config.slug };
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem(`guest_cart_${config.slug}`);
      if (token) headers['x-guest-token'] = token;
    }
    return headers;
  }, [config.slug]);

  const persistGuestToken = useCallback(
    (token: string | null) => {
      if (typeof window !== 'undefined' && token) {
        localStorage.setItem(`guest_cart_${config.slug}`, token);
      }
    },
    [config.slug],
  );

  const loadCart = useCallback(async () => {
    try {
      const res = await apiClient.get<HydratedCart>('/cart', { headers: getGuestHeaders() });
      setCart(res.data);
      persistGuestToken(res.data.guestToken);
    } catch {
      // Guest cart starts empty
    }
  }, [getGuestHeaders, persistGuestToken]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('x-tenant-host', `${config.slug}.localhost:3000`);
    }
    let active = true;
    const run = async () => {
      if (!active) return;

      // Soporte de enlace mágico de recuperación de carrito abandonado (?recoverCart=<token>)
      const params =
        typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const recoverToken = params?.get('recoverCart');

      if (recoverToken) {
        try {
          const recRes = await apiClient.post<{
            recovered: boolean;
            guestToken: string | null;
            message: string;
            cart: HydratedCart | null;
          }>(
            '/abandoned-carts/recover',
            { token: recoverToken },
            { headers: { 'x-tenant-slug': config.slug } },
          );
          if (active && recRes.data.recovered && recRes.data.cart) {
            persistGuestToken(recRes.data.guestToken);
            setCart(recRes.data.cart);
            setDrawerOpen(true);
            setToast(recRes.data.message);
          } else if (active && recRes.data.message) {
            setToast(recRes.data.message);
          }
          if (typeof window !== 'undefined') {
            params?.delete('recoverCart');
            const qs = params?.toString();
            window.history.replaceState(
              {},
              '',
              `${window.location.pathname}${qs ? `?${qs}` : ''}`,
            );
          }
        } catch (err) {
          if (active) {
            setError(extractErrorMessage(err, 'El enlace de recuperación no es válido o expiró.'));
          }
          await loadCart();
        }
      } else {
        await loadCart();
      }

      // Cargar Wishlist si el comprador está autenticado (silencioso si es invitado)
      try {
        const wlRes = await apiClient.get<Array<{ productId: string }>>('/wishlist', {
          headers: { 'x-tenant-slug': config.slug },
        });
        if (active) {
          setWishlistIds(new Set(wlRes.data.map((item) => item.productId)));
        }
      } catch {
        // Invitado sin sesión
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [config.slug, loadCart, persistGuestToken]);

  const handleToggleWishlist = async (productId: string) => {
    const isSaved = wishlistIds.has(productId);
    try {
      const headers = { 'x-tenant-slug': config.slug };
      if (isSaved) {
        await apiClient.delete(`/wishlist/${productId}`, { headers });
        setWishlistIds((prev) => {
          const next = new Set(prev);
          next.delete(productId);
          return next;
        });
        setToast('Producto eliminado de tus favoritos.');
      } else {
        await apiClient.post(`/wishlist/${productId}`, {}, { headers });
        setWishlistIds((prev) => new Set(prev).add(productId));
        setToast('Producto guardado en tus favoritos.');
      }
      setTimeout(() => setToast(null), 2500);
    } catch {
      setError('Inicia sesión en "Mi Cuenta" para guardar productos en tus favoritos.');
    }
  };

  const handleOpenReviews = async (productId: string) => {
    try {
      const res = await apiClient.get<PublicReviewsResponse>(
        `/storefront/products/${productId}/reviews`,
        { headers: { 'x-tenant-slug': config.slug } },
      );
      setReviewsModal(res.data);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudieron cargar las reseñas del producto.'));
    }
  };

  const fetchFilteredProducts = async (
    nextSearch: string,
    nextCategory: string,
    nextSort: string,
  ) => {
    try {
      const res = await apiClient.get<{ items: StorefrontProduct[] }>('/storefront/products', {
        headers: { 'x-tenant-slug': config.slug },
        params: {
          search: nextSearch.trim() || undefined,
          categoryId: nextCategory || undefined,
          sort: nextSort,
          limit: 40,
        },
      });
      const list = res.data.items ?? [];
      setProducts(list);
      setSelectedVariants((prev) => {
        const next = { ...prev };
        for (const p of list) {
          if (!next[p.id] && p.variants[0]) next[p.id] = p.variants[0].id;
        }
        return next;
      });
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudieron filtrar los productos.'));
    }
  };

  const handleAddToCart = async (product: StorefrontProduct) => {
    const variantId = selectedVariants[product.id] ?? product.variants[0]?.id;
    if (!variantId) return;
    const qty = quantities[product.id] ?? Math.max(1, product.minOrderQty);
    setBusy(true);
    setError(null);
    setToast(null);
    try {
      const res = await apiClient.post<HydratedCart>(
        '/cart/items',
        { variantId, quantity: qty },
        { headers: getGuestHeaders() },
      );
      setCart(res.data);
      persistGuestToken(res.data.guestToken);
      setDrawerOpen(true);
      setToast(`Agregado ${qty}× ${product.name} a tu carrito.`);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo agregar al carrito.'));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateCartQty = async (variantId: string, nextQty: number) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.patch<HydratedCart>(
        `/cart/items/${variantId}`,
        { quantity: nextQty },
        { headers: getGuestHeaders() },
      );
      setCart(res.data);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo actualizar la cantidad.'));
    } finally {
      setBusy(false);
    }
  };

  const handleApplyCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<HydratedCart>(
        '/cart/coupon',
        { code: couponInput.trim() },
        { headers: getGuestHeaders() },
      );
      setCart(res.data);
      setCouponInput('');
      setToast(`Cupón ${res.data.couponCode} aplicado.`);
    } catch (err) {
      setError(extractErrorMessage(err, 'Cupón inválido o no aplicable.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveCoupon = async () => {
    setBusy(true);
    try {
      const res = await apiClient.delete<HydratedCart>('/cart/coupon', {
        headers: getGuestHeaders(),
      });
      setCart(res.data);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`min-h-screen ${isDark ? 'bg-slate-950 text-white' : 'bg-slate-50 text-slate-900'}`}>
      {/* Announcement bar */}
      {config.theme?.announcementText && (
        <div
          className="px-4 py-2 text-center text-xs font-semibold text-white"
          style={{ backgroundColor: accentColor }}
        >
          {config.theme.announcementText}
        </div>
      )}

      {/* Store Navbar */}
      <header className="sticky top-0 z-30 shadow-sm" style={{ backgroundColor: primaryColor }}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 text-white">
          <Link href={`/store/${domain}`} className="flex items-center gap-2.5">
            {config.theme?.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={config.theme.logoUrl}
                alt={config.name}
                className="h-8 w-auto rounded bg-white/95 p-0.5 object-contain"
              />
            ) : (
              <span className="font-bold text-lg tracking-tight">{config.name}</span>
            )}
          </Link>

          <div className="flex items-center gap-2 sm:gap-3">
            <Link
              href={`/store/${domain}/account`}
              className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-white/90 hover:text-white px-2.5 py-1.5 rounded-lg hover:bg-white/10"
            >
              <User className="size-4" /> Mi Cuenta
            </Link>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs sm:text-sm font-semibold text-white shadow-sm transition-transform active:scale-95"
              style={{ backgroundColor: accentColor }}
            >
              <ShoppingCart className="size-4" />
              <span>Carrito</span>
              <span className="bg-white/20 px-2 py-0.5 rounded-full text-xs font-bold">
                {cart?.totalUnits ?? 0}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className={`border-b ${isDark ? 'border-slate-800 bg-slate-900/60' : 'border-slate-200 bg-white'}`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 sm:py-14 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="max-w-2xl space-y-2.5">
            <span
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full text-white"
              style={{ backgroundColor: accentColor }}
            >
              <Layers className="size-3.5" /> Venta Minorista B2C & Mayorista B2B
            </span>
            <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight">
              {config.theme?.heroTitle || config.name}
            </h1>
            <p className={`text-sm sm:text-base ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
              {config.theme?.heroSubtitle ||
                config.description ||
                'Explora nuestro catálogo actualizado con precios escalonados por cantidad en vivo.'}
            </p>
          </div>
          {config.minWholesaleQty && (
            <div
              className={`rounded-2xl border p-4 text-xs space-y-1 shrink-0 ${
                isDark ? 'bg-slate-900 border-slate-800' : 'bg-slate-50 border-slate-200'
              }`}
            >
              <p className="font-bold uppercase tracking-wide text-indigo-500">Beneficio Mayorista</p>
              <p>
                Compra desde <strong>{config.minWholesaleQty} unidades</strong> combinables para
                desbloquear descuentos automáticos en tu carrito.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Filters & Catalog Grid */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}
        {toast && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('');
                void fetchFilteredProducts(search, '', sort);
              }}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                selectedCategory === ''
                  ? 'text-white border-transparent'
                  : isDark
                    ? 'border-slate-700 text-slate-300'
                    : 'border-slate-200 bg-white text-slate-700'
              }`}
              style={selectedCategory === '' ? { backgroundColor: primaryColor } : undefined}
            >
              Todos
            </button>
            {config.categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat.id);
                  void fetchFilteredProducts(search, cat.id, sort);
                }}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                  selectedCategory === cat.id
                    ? 'text-white border-transparent'
                    : isDark
                      ? 'border-slate-700 text-slate-300'
                      : 'border-slate-200 bg-white text-slate-700'
                }`}
                style={selectedCategory === cat.id ? { backgroundColor: primaryColor } : undefined}
              >
                {cat.name}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-64">
              <Search className="size-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                className="pl-9 bg-white text-slate-900"
                placeholder="Buscar producto o SKU..."
                value={search}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearch(val);
                  void fetchFilteredProducts(val, selectedCategory, sort);
                }}
              />
            </div>
            <select
              value={sort}
              onChange={(e) => {
                const next = e.target.value;
                setSort(next);
                void fetchFilteredProducts(search, selectedCategory, next);
              }}
              className="h-9 rounded-lg border border-slate-200 bg-white text-slate-900 px-3 text-xs font-medium"
            >
              <option value="featured">Destacados</option>
              <option value="newest">Más nuevos</option>
              <option value="price_asc">Menor precio</option>
              <option value="price_desc">Mayor precio</option>
            </select>
          </div>
        </div>

        {products.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center space-y-2 text-slate-500">
            <Package className="size-10 mx-auto text-slate-300" />
            <p className="text-sm">No encontramos productos disponibles con estos filtros.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {products.map((product) => {
              const activeVariant =
                product.variants.find((v) => v.id === selectedVariants[product.id]) ??
                product.variants[0];
              const qty = quantities[product.id] ?? Math.max(1, product.minOrderQty);

              return (
                <article
                  key={product.id}
                  className={`rounded-2xl border overflow-hidden flex flex-col justify-between shadow-sm ${
                    isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
                  }`}
                >
                  <div>
                    <div className="relative aspect-[4/3] bg-slate-100 overflow-hidden">
                      {product.images[0] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={product.images[0].url}
                          alt={product.images[0].altText ?? product.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-300">
                          <Package className="size-12" />
                        </div>
                      )}
                      {product.wholesaleTiers.length > 0 && (
                        <span
                          className="absolute top-3 left-3 text-[11px] font-bold px-2.5 py-1 rounded-full text-white shadow"
                          style={{ backgroundColor: accentColor }}
                        >
                          Mayorista desde{' '}
                          {formatMoney(
                            product.lowestWholesalePrice ?? product.lowestRetailPrice,
                            config.currency,
                          )}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="Guardar en favoritos"
                        onClick={() => void handleToggleWishlist(product.id)}
                        className="absolute top-3 right-3 size-8 rounded-full bg-white/90 hover:bg-white shadow flex items-center justify-center transition-colors"
                      >
                        <Heart
                          className={`size-4 ${
                            wishlistIds.has(product.id)
                              ? 'fill-rose-500 text-rose-500'
                              : 'text-slate-600'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="p-5 space-y-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                            {product.category?.name ?? product.brand ?? 'Catálogo'}
                          </p>
                          <button
                            type="button"
                            onClick={() => void handleOpenReviews(product.id)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600 hover:underline"
                          >
                            <Star className="size-3 fill-amber-400 text-amber-500" />
                            {product.reviewsCount && product.reviewsCount > 0
                              ? `${product.ratingAvg ?? 5} (${product.reviewsCount})`
                              : 'Reseñas'}
                          </button>
                        </div>
                        <h2 className="font-bold text-base leading-snug mt-0.5">{product.name}</h2>
                        {product.shortDescription && (
                          <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                            {product.shortDescription}
                          </p>
                        )}
                      </div>

                      {activeVariant && (
                        <div className="flex items-baseline gap-2">
                          <span className="text-xl font-extrabold">
                            {formatMoney(activeVariant.retailPrice, config.currency)}
                          </span>
                          {activeVariant.compareAtPrice && (
                            <span className="text-xs text-slate-400 line-through">
                              {formatMoney(activeVariant.compareAtPrice, config.currency)}
                            </span>
                          )}
                          <span className="ml-auto text-[11px] text-slate-500">
                            Stock: {activeVariant.availableStock}
                          </span>
                        </div>
                      )}

                      {/* Selector de Variantes */}
                      {product.variants.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {product.variants.map((v) => {
                            const selected = activeVariant?.id === v.id;
                            return (
                              <button
                                key={v.id}
                                type="button"
                                disabled={v.availableStock <= 0}
                                onClick={() =>
                                  setSelectedVariants((prev) => ({ ...prev, [product.id]: v.id }))
                                }
                                className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                                  selected
                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                                    : v.availableStock <= 0
                                      ? 'border-slate-200 text-slate-300 line-through cursor-not-allowed'
                                      : 'border-slate-200 text-slate-600 hover:border-slate-400'
                                }`}
                              >
                                {v.title}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Tabla Mayorista B2B */}
                      {product.wholesaleTiers.length > 0 && (
                        <div
                          className={`rounded-xl p-2.5 space-y-1 text-xs border ${
                            isDark
                              ? 'bg-slate-800/60 border-slate-700'
                              : 'bg-emerald-50/70 border-emerald-200'
                          }`}
                        >
                          <p className="font-bold text-emerald-700 text-[11px] uppercase">
                            Escala Mayorista (combinable entre variantes)
                          </p>
                          {product.wholesaleTiers.map((tier) => (
                            <div key={tier.id} className="flex justify-between">
                              <span>
                                {tier.minQuantity}
                                {tier.maxQuantity ? `–${tier.maxQuantity}` : '+'} uds{' '}
                                {tier.label ? `· ${tier.label}` : ''}
                              </span>
                              <strong className="text-emerald-800">
                                {formatMoney(tier.unitPrice, config.currency)} c/u
                              </strong>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Cantidad + Botón Agregar */}
                  <div className="px-5 pb-5 pt-2 flex items-center gap-2">
                    <div className="inline-flex items-center border border-slate-200 rounded-lg bg-white text-slate-900">
                      <button
                        type="button"
                        className="p-2 hover:bg-slate-100 rounded-l-lg"
                        onClick={() =>
                          setQuantities((prev) => ({
                            ...prev,
                            [product.id]: Math.max(1, qty - 1),
                          }))
                        }
                      >
                        <Minus className="size-3.5" />
                      </button>
                      <span className="w-8 text-center text-xs font-bold">{qty}</span>
                      <button
                        type="button"
                        className="p-2 hover:bg-slate-100 rounded-r-lg"
                        onClick={() =>
                          setQuantities((prev) => ({ ...prev, [product.id]: qty + 1 }))
                        }
                      >
                        <Plus className="size-3.5" />
                      </button>
                    </div>
                    <Button
                      type="button"
                      disabled={busy || !activeVariant || activeVariant.availableStock <= 0}
                      onClick={() => void handleAddToCart(product)}
                      className="flex-1 h-9 text-white"
                      style={{ backgroundColor: accentColor }}
                    >
                      <ShoppingCart className="size-4" />
                      {activeVariant && activeVariant.availableStock > 0
                        ? 'Agregar al carrito'
                        : 'Sin stock'}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {/* Slide-over Smart B2C/B2B Cart Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
          <div className="w-full max-w-md bg-white text-slate-900 h-full shadow-2xl flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold">
                <ShoppingCart className="size-5 text-indigo-600" />
                <span>Tu Carrito ({cart?.totalUnits ?? 0} uds.)</span>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100"
              >
                <X className="size-5" />
              </button>
            </div>

            {/* Free Shipping Progress */}
            {cart && cart.freeShippingThreshold !== null && cart.totalUnits > 0 && (
              <div className="px-5 py-2.5 bg-indigo-50 border-b border-indigo-100 text-xs text-indigo-900 flex items-center gap-2">
                <Truck className="size-4 text-indigo-600 shrink-0" />
                {cart.amountToFreeShipping === 0 ? (
                  <span className="font-semibold text-emerald-700">
                    ¡Alcanzaste envío gratis en tu pedido!
                  </span>
                ) : (
                  <span>
                    Te faltan{' '}
                    <strong>{formatMoney(cart.amountToFreeShipping ?? 0, cart.currency)}</strong>{' '}
                    para desbloquear envío gratis.
                  </span>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {!cart || cart.items.length === 0 ? (
                <div className="text-center py-12 text-slate-500 text-sm space-y-2">
                  <ShoppingCart className="size-10 mx-auto text-slate-300" />
                  <p>Tu carrito está vacío.</p>
                </div>
              ) : (
                cart.items.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200 p-3 space-y-2 text-xs"
                  >
                    <div className="flex justify-between gap-2">
                      <div>
                        <p className="font-bold text-slate-900">{item.productName}</p>
                        <p className="text-slate-500">{item.variantTitle}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleUpdateCartQty(item.variantId, 0)}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>

                    <div className="flex items-center justify-between">
                      <div className="inline-flex items-center border border-slate-200 rounded-lg">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUpdateCartQty(item.variantId, item.quantity - 1)}
                          className="p-1.5 hover:bg-slate-100"
                        >
                          <Minus className="size-3" />
                        </button>
                        <span className="w-8 text-center font-bold">{item.quantity}</span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUpdateCartQty(item.variantId, item.quantity + 1)}
                          className="p-1.5 hover:bg-slate-100"
                        >
                          <Plus className="size-3" />
                        </button>
                      </div>
                      <div className="text-right">
                        {item.isWholesaleTierApplied && (
                          <span className="block text-[10px] font-bold text-emerald-700">
                            {item.wholesaleTierLabel} ({formatMoney(item.appliedUnitPrice, cart.currency)} c/u)
                          </span>
                        )}
                        <span className="font-bold text-sm text-slate-900">
                          {formatMoney(item.lineTotal, cart.currency)}
                        </span>
                      </div>
                    </div>

                    {item.nextWholesaleTier && (
                      <p className="text-[11px] bg-amber-50 text-amber-800 rounded-lg px-2.5 py-1 border border-amber-200">
                        Agrega <strong>{item.nextWholesaleTier.unitsNeeded} uds más</strong> de este
                        producto para bajar a{' '}
                        <strong>{formatMoney(item.nextWholesaleTier.unitPrice, cart.currency)}</strong>{' '}
                        c/u!
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>

            {cart && cart.items.length > 0 && (
              <div className="border-t border-slate-200 p-5 space-y-4 bg-slate-50">
                <form onSubmit={handleApplyCoupon} className="flex gap-2">
                  <div className="relative flex-1">
                    <Tag className="size-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <Input
                      className="pl-8 bg-white h-9 text-xs"
                      placeholder="Cupón (ej. BIENVENIDA10)"
                      value={couponInput}
                      onChange={(e) => setCouponInput(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm" variant="outline" disabled={busy}>
                    Aplicar
                  </Button>
                </form>

                <div className="space-y-1 text-xs text-slate-600">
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
                  {cart.couponCode && (
                    <div className="flex justify-between items-center text-emerald-700">
                      <span>
                        Cupón <strong>{cart.couponCode}</strong>{' '}
                        <button
                          type="button"
                          onClick={() => void handleRemoveCoupon()}
                          className="underline text-rose-600 ml-1"
                        >
                          quitar
                        </button>
                      </span>
                      <span>-{formatMoney(cart.couponDiscount, cart.currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-base font-extrabold text-slate-900 pt-2 border-t border-slate-200">
                    <span>Total estimado</span>
                    <span>{formatMoney(cart.estimatedTotal, cart.currency)}</span>
                  </div>
                </div>

                <Link href={`/store/${domain}/checkout`} className="block">
                  <Button
                    type="button"
                    className="w-full h-11 text-white font-semibold"
                    style={{ backgroundColor: accentColor }}
                  >
                    Finalizar Compra / Pedido B2B <ArrowRight className="size-4" />
                  </Button>
                </Link>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal de Reseñas Verificadas */}
      {reviewsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4">
          <div className="bg-white text-slate-900 rounded-2xl max-w-lg w-full max-h-[80vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">{reviewsModal.productName}</h3>
                <p className="text-xs text-slate-500">
                  {reviewsModal.reviewsCount > 0
                    ? `Promedio ${reviewsModal.averageRating} ★ · ${reviewsModal.reviewsCount} reseña(s) verificada(s)`
                    : 'Aún no hay reseñas verificadas para este producto'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewsModal(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3">
              {reviewsModal.items.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-6">
                  Sé el primero en calificar este producto desde &ldquo;Mi Cuenta&rdquo; al recibir tu pedido.
                </p>
              ) : (
                reviewsModal.items.map((rev) => (
                  <div
                    key={rev.id}
                    className="border border-slate-200 rounded-xl p-3.5 space-y-1 bg-slate-50/70"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-900">{rev.authorName}</span>
                      <span className="text-amber-500 font-bold">
                        {'★'.repeat(rev.rating)}
                        {'☆'.repeat(5 - rev.rating)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">{rev.comment || 'Compra verificada.'}</p>
                    <p className="text-[11px] text-emerald-700 font-semibold">
                      ✓ Compra verificada entregada
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
