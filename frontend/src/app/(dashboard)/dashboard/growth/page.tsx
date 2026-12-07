'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Lock,
  Mail,
  Play,
  Plus,
  RefreshCw,
  ShoppingCart,
  Star,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { DashboardNav, type DashboardStoreOption } from '@/components/dashboard/DashboardNav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import apiClient from '@/lib/api-client';
import { extractErrorMessage, formatDate, formatMoney, statusBadgeClass } from '@/lib/format';
import { uploadFileViaPresignedUrl } from '@/lib/storage-upload';

interface CsvImportErrorRow {
  rowNumber: number;
  productSlug: string;
  sku: string;
  error: string;
}

interface CsvImportJobItem {
  id: string;
  fileKey: string;
  status: string;
  totalRows: number;
  processedRows: number;
  failedRows: number;
  errorReportJson: CsvImportErrorRow[] | null;
  createdAt: string;
  completedAt: string | null;
}

interface AbandonedAnalytics {
  currency: string;
  totalDetected: number;
  emailsSent: number;
  stillAbandonedCount: number;
  reactivatedCount: number;
  recoveredCount: number;
  recoveryRatePercent: number;
  potentialRevenue: number;
  recoveredRevenue: number;
}

interface AbandonedCartItem {
  id: string;
  status: string;
  recovered: boolean;
  customer: {
    fullName: string;
    email: string;
    customerTier: string;
  } | null;
  itemsCount: number;
  totalUnits: number;
  estimatedValue: number;
  currency: string;
  lastActivityAt: string;
  abandonedEmailSentAt: string | null;
  itemsPreview: Array<{ productName: string; variantTitle: string; quantity: number }>;
}

interface CouponItem {
  id: string;
  code: string;
  discountType: 'PERCENTAGE' | 'FIXED_AMOUNT';
  value: number;
  minPurchaseAmount: number | null;
  maxUses: number | null;
  usedCount: number;
  expiresAt: string | null;
  isActive: boolean;
  isExpired: boolean;
  isExhausted: boolean;
}

interface ModerationReviewItem {
  id: string;
  rating: number;
  comment: string | null;
  isPublished: boolean;
  createdAt: string;
  product: { id: string; name: string; slug: string };
  customer: { id: string; fullName: string; email: string };
}

type ActiveTab = 'csv' | 'abandoned' | 'coupons' | 'reviews';

export default function DashboardGrowthPage() {
  const [stores, setStores] = useState<DashboardStoreOption[]>([]);
  const [selectedSlug, setSelectedSlug] = useState('');
  const [activeTab, setActiveTab] = useState<ActiveTab>('csv');

  // CSV Importer state
  const [csvJobs, setCsvJobs] = useState<CsvImportJobItem[]>([]);
  const [csvBlockedMsg, setCsvBlockedMsg] = useState<string | null>(null);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);

  // Abandoned Carts state
  const [abandonedAnalytics, setAbandonedAnalytics] = useState<AbandonedAnalytics | null>(null);
  const [abandonedList, setAbandonedList] = useState<AbandonedCartItem[]>([]);
  const [abandonedBlockedMsg, setAbandonedBlockedMsg] = useState<string | null>(null);

  // Coupons state
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [couponCode, setCouponCode] = useState('');
  const [couponType, setCouponType] = useState<'PERCENTAGE' | 'FIXED_AMOUNT'>('PERCENTAGE');
  const [couponValue, setCouponValue] = useState('10');
  const [couponMinPurchase, setCouponMinPurchase] = useState('');
  const [couponMaxUses, setCouponMaxUses] = useState('');
  const [couponExpiresAt, setCouponExpiresAt] = useState('');

  // Reviews & Reports state
  const [reviews, setReviews] = useState<ModerationReviewItem[]>([]);
  const [salesReportStatus, setSalesReportStatus] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStores = useCallback(async () => {
    const res = await apiClient.get<DashboardStoreOption[]>('/tenants/mine');
    setStores(res.data);
    if (res.data.length > 0 && !selectedSlug) {
      setSelectedSlug(res.data[0].slug);
    }
    return res.data;
  }, [selectedSlug]);

  const loadGrowthData = useCallback(async (slug: string) => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    setCsvBlockedMsg(null);
    setAbandonedBlockedMsg(null);
    const headers = { 'x-tenant-slug': slug };

    const [csvRes, abandonedAnalyticsRes, abandonedListRes, couponsRes, reviewsRes] =
      await Promise.allSettled([
        apiClient.get<{ items: CsvImportJobItem[] }>('/csv-imports', { headers }),
        apiClient.get<AbandonedAnalytics>('/abandoned-carts/analytics', { headers }),
        apiClient.get<{ items: AbandonedCartItem[] }>('/abandoned-carts', { headers }),
        apiClient.get<CouponItem[]>('/coupons', { headers }),
        apiClient.get<{ items: ModerationReviewItem[] }>('/reviews/manage', { headers }),
      ]);

    if (csvRes.status === 'fulfilled') {
      setCsvJobs(csvRes.value.data.items ?? []);
    } else {
      setCsvJobs([]);
      setCsvBlockedMsg(
        extractErrorMessage(
          csvRes.reason,
          'El importador masivo CSV/Excel está disponible desde el Plan Crecimiento Pro.',
        ),
      );
    }

    if (abandonedAnalyticsRes.status === 'fulfilled' && abandonedListRes.status === 'fulfilled') {
      setAbandonedAnalytics(abandonedAnalyticsRes.value.data);
      setAbandonedList(abandonedListRes.value.data.items ?? []);
    } else {
      setAbandonedAnalytics(null);
      setAbandonedList([]);
      setAbandonedBlockedMsg(
        extractErrorMessage(
          abandonedAnalyticsRes.status === 'rejected'
            ? abandonedAnalyticsRes.reason
            : abandonedListRes.status === 'rejected'
              ? abandonedListRes.reason
              : null,
          'La recuperación automática de carritos está disponible desde el Plan Crecimiento Pro.',
        ),
      );
    }

    if (couponsRes.status === 'fulfilled') {
      setCoupons(couponsRes.value.data ?? []);
    } else {
      setCoupons([]);
    }

    if (reviewsRes.status === 'fulfilled') {
      setReviews(reviewsRes.value.data.items ?? []);
    } else {
      setReviews([]);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const list = await loadStores();
        if (active && list.length > 0) {
          await loadGrowthData(list[0].slug);
        } else if (active) {
          setLoading(false);
        }
      } catch (err) {
        if (active) {
          setError(extractErrorMessage(err, 'Inicia sesión para gestionar el crecimiento.'));
          setLoading(false);
        }
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [loadStores, loadGrowthData]);

  const handleSelectStore = (slug: string) => {
    setSelectedSlug(slug);
    void loadGrowthData(slug);
  };

  const downloadBlobEndpoint = async (path: string, fallbackName: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.get<Blob>(path, {
        headers: { 'x-tenant-slug': selectedSlug },
        responseType: 'blob',
      });
      const blobUrl = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo descargar el archivo.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCsvFileUpload = async (file: File) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const headers = { 'x-tenant-slug': selectedSlug };
      let jobId: string;

      if (file.name.toLowerCase().endsWith('.xlsx')) {
        const uploaded = await uploadFileViaPresignedUrl(selectedSlug, 'csv-import', file);
        const created = await apiClient.post<{ id: string }>(
          '/csv-imports',
          { fileKey: uploaded.objectKey, fileName: file.name },
          { headers },
        );
        jobId = created.data.id;
      } else {
        const csvContent = await file.text();
        const created = await apiClient.post<{ id: string }>(
          '/csv-imports',
          { csvContent, fileName: file.name },
          { headers },
        );
        jobId = created.data.id;
      }

      setFeedback(`Archivo "${file.name}" encolado correctamente (Job ${jobId.slice(0, 8)}).`);
      await loadGrowthData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo subir el archivo de importación.'));
    } finally {
      setBusy(false);
    }
  };

  const handleProcessCsvJobNow = async (jobId: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<CsvImportJobItem>(
        `/csv-imports/${jobId}/process`,
        {},
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setFeedback(
        `Importación finalizada: ${res.data.processedRows} filas importadas, ${res.data.failedRows} con error.`,
      );
      await loadGrowthData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo procesar el lote CSV.'));
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerAbandonedScan = async () => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiClient.post<{
        scanned: number;
        notified: number;
        skippedAlreadyOrdered: number;
      }>('/abandoned-carts/scan', { inactiveMinutes: 180 }, { headers: { 'x-tenant-slug': selectedSlug } });
      setFeedback(
        `Escaneo completado: ${res.data.scanned} evaluados, ${res.data.notified} correos enviados.`,
      );
      await loadGrowthData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo ejecutar el escaneo de carritos.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiClient.post(
        '/coupons',
        {
          code: couponCode.trim().toUpperCase(),
          discountType: couponType,
          value: Number(couponValue),
          minPurchaseAmount: couponMinPurchase ? Number(couponMinPurchase) : null,
          maxUses: couponMaxUses ? Number(couponMaxUses) : null,
          expiresAt: couponExpiresAt ? new Date(couponExpiresAt).toISOString() : null,
        },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setCouponCode('');
      setCouponValue('10');
      setCouponMinPurchase('');
      setCouponMaxUses('');
      setCouponExpiresAt('');
      setFeedback('Cupón creado exitosamente.');
      await loadGrowthData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo crear el cupón.'));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleCoupon = async (coupon: CouponItem) => {
    if (!selectedSlug) return;
    setBusy(true);
    try {
      await apiClient.patch(
        `/coupons/${coupon.id}`,
        { isActive: !coupon.isActive },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      await loadGrowthData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo actualizar el cupón.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCoupon = async (couponId: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    try {
      await apiClient.delete(`/coupons/${couponId}`, {
        headers: { 'x-tenant-slug': selectedSlug },
      });
      setFeedback('Cupón eliminado.');
      await loadGrowthData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo eliminar el cupón.'));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleReviewVisibility = async (review: ModerationReviewItem) => {
    if (!selectedSlug) return;
    setBusy(true);
    try {
      await apiClient.patch(
        `/reviews/manage/${review.id}/visibility`,
        { isPublished: !review.isPublished },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      await loadGrowthData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo moderar la reseña.'));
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
        onRefresh={() => void loadGrowthData(selectedSlug)}
      />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-extrabold text-slate-900">
              Crecimiento Pro & Automatización
            </h2>
            <p className="text-sm text-slate-500">
              Importador masivo CSV/Excel, recuperación automática de carritos, cupones, reseñas verificadas y reportes.
            </p>
          </div>
          <div className="inline-flex bg-white border border-slate-200 rounded-xl p-1 gap-1 overflow-x-auto">
            {(
              [
                { id: 'csv', label: 'Importador CSV', icon: FileSpreadsheet },
                { id: 'abandoned', label: 'Carritos Abandonados', icon: ShoppingCart },
                { id: 'coupons', label: 'Cupones', icon: Tag },
                { id: 'reviews', label: 'Reseñas & Reportes', icon: Star },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    activeTab === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="size-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-3 text-sm">
            {error}
          </div>
        )}
        {feedback && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl p-3 text-sm">
            {feedback}
          </div>
        )}

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-sm text-slate-500">
            Cargando herramientas de crecimiento...
          </div>
        ) : (
          <>
            {/* TAB 1: CSV / EXCEL BULK IMPORTER */}
            {activeTab === 'csv' && (
              <section className="space-y-6">
                {csvBlockedMsg ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <Lock className="size-5 text-amber-600 mt-0.5 shrink-0" />
                      <div>
                        <h3 className="font-bold text-amber-950">Función incluida en Plan Pro</h3>
                        <p className="text-sm text-amber-800 mt-0.5">{csvBlockedMsg}</p>
                      </div>
                    </div>
                    <Link href="/dashboard">
                      <Button size="sm">Actualizar Plan</Button>
                    </Link>
                  </div>
                ) : (
                  <>
                    <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="font-bold text-slate-900">
                            Carga y Actualización Masiva de Catálogo (CSV / Excel)
                          </h3>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Crea o actualiza productos, variantes por SKU, stock y tramos mayoristas B2B en segundo plano vía BullMQ.
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void downloadBlobEndpoint(
                                '/csv-imports/template?format=csv',
                                'plantilla-catalogo.csv',
                              )
                            }
                          >
                            <Download className="size-3.5" /> Plantilla CSV
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void downloadBlobEndpoint(
                                '/csv-imports/template?format=xlsx',
                                'plantilla-catalogo.xlsx',
                              )
                            }
                          >
                            <FileSpreadsheet className="size-3.5" /> Plantilla Excel (.xlsx)
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              void downloadBlobEndpoint(
                                '/reports/catalog.csv',
                                `catalogo-${selectedSlug}.csv`,
                              )
                            }
                          >
                            <Download className="size-3.5" /> Exportar Catálogo actual
                          </Button>
                        </div>
                      </div>

                      <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 hover:border-indigo-400 rounded-2xl p-8 cursor-pointer bg-slate-50/70 transition-colors">
                        <Upload className="size-8 text-indigo-600 mb-2" />
                        <span className="text-sm font-bold text-slate-900">
                          Selecciona un archivo .CSV o .XLSX para importar
                        </span>
                        <span className="text-xs text-slate-500 mt-1">
                          Máximo 10 MB · Soporta formato B2B: <code>6-11:38.00:Media Docena|12+:32.00:Docena</code>
                        </span>
                        <input
                          type="file"
                          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                          className="hidden"
                          disabled={busy}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleCsvFileUpload(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
                        <h3 className="font-bold text-slate-900 text-sm">
                          Historial de Importaciones ({csvJobs.length})
                        </h3>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => void loadGrowthData(selectedSlug)}
                        >
                          <RefreshCw className="size-3" /> Actualizar
                        </Button>
                      </div>
                      {csvJobs.length === 0 ? (
                        <p className="p-8 text-center text-sm text-slate-500">
                          Todavía no has ejecutado importaciones masivas en esta tienda.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {csvJobs.map((job) => {
                            const errs = Array.isArray(job.errorReportJson)
                              ? job.errorReportJson
                              : [];
                            const isExpanded = expandedJobId === job.id;
                            const pct =
                              job.totalRows > 0
                                ? Math.round(
                                    ((job.processedRows + job.failedRows) / job.totalRows) * 100,
                                  )
                                : 0;

                            return (
                              <div key={job.id} className="p-4 sm:px-6 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                  <div>
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-xs font-bold text-slate-900">
                                        #{job.id.slice(0, 8)}
                                      </span>
                                      <span
                                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${statusBadgeClass(job.status)}`}
                                      >
                                        {job.status}
                                      </span>
                                      <span className="text-xs text-slate-400">
                                        {formatDate(job.createdAt)}
                                      </span>
                                    </div>
                                    <p className="text-xs text-slate-600 mt-1">
                                      Total: <strong>{job.totalRows}</strong> · Importadas:{' '}
                                      <strong className="text-emerald-700">
                                        {job.processedRows}
                                      </strong>{' '}
                                      · Errores:{' '}
                                      <strong className="text-red-600">{job.failedRows}</strong>
                                    </p>
                                  </div>

                                  <div className="flex items-center gap-2">
                                    {(job.status === 'QUEUED' || job.status === 'FAILED') && (
                                      <Button
                                        size="xs"
                                        disabled={busy}
                                        onClick={() => void handleProcessCsvJobNow(job.id)}
                                      >
                                        <Play className="size-3" /> Procesar
                                      </Button>
                                    )}
                                    {errs.length > 0 && (
                                      <>
                                        <Button
                                          size="xs"
                                          variant="outline"
                                          onClick={() =>
                                            setExpandedJobId(isExpanded ? null : job.id)
                                          }
                                        >
                                          <AlertTriangle className="size-3 text-amber-600" /> Ver
                                          errores ({errs.length})
                                        </Button>
                                        <Button
                                          size="xs"
                                          variant="outline"
                                          disabled={busy}
                                          onClick={() =>
                                            void downloadBlobEndpoint(
                                              `/csv-imports/${job.id}/errors.csv`,
                                              `errores-${job.id.slice(0, 8)}.csv`,
                                            )
                                          }
                                        >
                                          <Download className="size-3" /> Errores CSV
                                        </Button>
                                      </>
                                    )}
                                  </div>
                                </div>

                                {job.totalRows > 0 && (
                                  <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                    <div
                                      className="h-full bg-indigo-600 transition-all"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                )}

                                {isExpanded && errs.length > 0 && (
                                  <div className="bg-red-50/70 border border-red-200 rounded-xl p-3 text-xs space-y-1.5 max-h-48 overflow-y-auto">
                                    {errs.map((er, idx) => (
                                      <div key={`${er.rowNumber}-${idx}`} className="text-red-800">
                                        <strong>Fila {er.rowNumber}</strong>
                                        {er.sku ? ` (SKU: ${er.sku})` : ''}: {er.error}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}

            {/* TAB 2: ABANDONED CARTS */}
            {activeTab === 'abandoned' && (
              <section className="space-y-6">
                {abandonedBlockedMsg ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <Lock className="size-5 text-amber-600 mt-0.5 shrink-0" />
                      <div>
                        <h3 className="font-bold text-amber-950">Función incluida en Plan Pro</h3>
                        <p className="text-sm text-amber-800 mt-0.5">{abandonedBlockedMsg}</p>
                      </div>
                    </div>
                    <Link href="/dashboard">
                      <Button size="sm">Actualizar Plan</Button>
                    </Link>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-slate-600">
                        BullMQ detecta automáticamente cada 30 min carritos con más de 3 horas de inactividad y envía 1 recordatorio con enlace mágico de recuperación.
                      </p>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void handleTriggerAbandonedScan()}
                      >
                        <Mail className="size-3.5" /> Ejecutar escaneo ahora
                      </Button>
                    </div>

                    {abandonedAnalytics && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="bg-white border border-slate-200 rounded-2xl p-5">
                          <p className="text-xs font-semibold text-slate-500">
                            Carritos Detectados / Emails
                          </p>
                          <p className="text-2xl font-extrabold text-slate-900 mt-1">
                            {abandonedAnalytics.emailsSent}
                          </p>
                          <p className="text-xs text-slate-400 mt-1">
                            Activos por recuperar: {abandonedAnalytics.stillAbandonedCount + abandonedAnalytics.reactivatedCount}
                          </p>
                        </div>
                        <div className="bg-white border border-slate-200 rounded-2xl p-5">
                          <p className="text-xs font-semibold text-slate-500">
                            Carritos Recuperados
                          </p>
                          <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                            {abandonedAnalytics.recoveredCount}
                          </p>
                          <p className="text-xs text-emerald-600 mt-1">
                            Tasa de conversión: {abandonedAnalytics.recoveryRatePercent}%
                          </p>
                        </div>
                        <div className="bg-white border border-slate-200 rounded-2xl p-5">
                          <p className="text-xs font-semibold text-slate-500">
                            Ingresos Recuperados
                          </p>
                          <p className="text-2xl font-extrabold text-indigo-700 mt-1">
                            {formatMoney(
                              abandonedAnalytics.recoveredRevenue,
                              abandonedAnalytics.currency,
                            )}
                          </p>
                          <p className="text-xs text-slate-400 mt-1">
                            Ventas rescatadas vía email
                          </p>
                        </div>
                        <div className="bg-white border border-slate-200 rounded-2xl p-5">
                          <p className="text-xs font-semibold text-slate-500">
                            Ingresos Potenciales en Curso
                          </p>
                          <p className="text-2xl font-extrabold text-slate-900 mt-1">
                            {formatMoney(
                              abandonedAnalytics.potentialRevenue,
                              abandonedAnalytics.currency,
                            )}
                          </p>
                          <p className="text-xs text-slate-400 mt-1">En carritos pendientes</p>
                        </div>
                      </div>
                    )}

                    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-100">
                        <h3 className="font-bold text-slate-900 text-sm">
                          Detalle de Carritos Notificados ({abandonedList.length})
                        </h3>
                      </div>
                      {abandonedList.length === 0 ? (
                        <p className="p-8 text-center text-sm text-slate-500">
                          No hay carritos abandonados registrados todavía.
                        </p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-slate-50 text-slate-500 uppercase text-[11px]">
                              <tr>
                                <th className="px-4 py-3">Cliente</th>
                                <th className="px-4 py-3">Productos</th>
                                <th className="px-4 py-3">Valor estimado</th>
                                <th className="px-4 py-3">Email enviado</th>
                                <th className="px-4 py-3">Estado</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {abandonedList.map((item) => (
                                <tr key={item.id}>
                                  <td className="px-4 py-3">
                                    <p className="font-bold text-slate-900">
                                      {item.customer?.fullName ?? 'Cliente'}
                                    </p>
                                    <p className="text-slate-500">{item.customer?.email ?? '—'}</p>
                                  </td>
                                  <td className="px-4 py-3 text-slate-600">
                                    {item.totalUnits} uds (
                                    {item.itemsPreview
                                      .map((p) => `${p.productName} ×${p.quantity}`)
                                      .join(', ')}
                                    )
                                  </td>
                                  <td className="px-4 py-3 font-bold text-slate-900">
                                    {formatMoney(item.estimatedValue, item.currency)}
                                  </td>
                                  <td className="px-4 py-3 text-slate-500">
                                    {item.abandonedEmailSentAt
                                      ? formatDate(item.abandonedEmailSentAt)
                                      : '—'}
                                  </td>
                                  <td className="px-4 py-3">
                                    <span
                                      className={`px-2 py-0.5 rounded-full font-semibold border ${
                                        item.recovered
                                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                          : 'bg-amber-50 text-amber-700 border-amber-200'
                                      }`}
                                    >
                                      {item.recovered ? 'RECUPERADO' : item.status}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}

            {/* TAB 3: COUPONS */}
            {activeTab === 'coupons' && (
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <form
                  onSubmit={handleCreateCoupon}
                  className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-6 space-y-3 h-fit"
                >
                  <h3 className="font-bold text-slate-900 flex items-center gap-2">
                    <Plus className="size-4 text-indigo-600" /> Crear Cupón Promocional
                  </h3>
                  <Input
                    required
                    placeholder="Código (ej. MAYORISTA15)"
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={couponType}
                      onChange={(e) =>
                        setCouponType(e.target.value as 'PERCENTAGE' | 'FIXED_AMOUNT')
                      }
                      className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700"
                    >
                      <option value="PERCENTAGE">Porcentaje (%)</option>
                      <option value="FIXED_AMOUNT">Monto fijo ($)</option>
                    </select>
                    <Input
                      required
                      type="number"
                      step="0.01"
                      min="0.01"
                      placeholder="Valor"
                      value={couponValue}
                      onChange={(e) => setCouponValue(e.target.value)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="Compra mínima ($)"
                      value={couponMinPurchase}
                      onChange={(e) => setCouponMinPurchase(e.target.value)}
                    />
                    <Input
                      type="number"
                      min="1"
                      placeholder="Usos máximos"
                      value={couponMaxUses}
                      onChange={(e) => setCouponMaxUses(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">
                      Fecha de vencimiento (opcional)
                    </label>
                    <Input
                      type="datetime-local"
                      value={couponExpiresAt}
                      onChange={(e) => setCouponExpiresAt(e.target.value)}
                    />
                  </div>
                  <Button type="submit" disabled={busy} className="w-full">
                    Crear Cupón
                  </Button>
                </form>

                <div className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-100">
                    <h3 className="font-bold text-slate-900 text-sm">
                      Cupones de la Tienda ({coupons.length})
                    </h3>
                  </div>
                  {coupons.length === 0 ? (
                    <p className="p-8 text-center text-sm text-slate-500">
                      Aún no creaste cupones de descuento.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {coupons.map((c) => (
                        <div
                          key={c.id}
                          className="p-4 sm:px-6 flex flex-wrap items-center justify-between gap-3"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-extrabold text-sm text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-lg">
                                {c.code}
                              </span>
                              <span className="text-xs font-bold text-slate-800">
                                {c.discountType === 'PERCENTAGE'
                                  ? `${c.value}% OFF`
                                  : `${formatMoney(c.value)} OFF`}
                              </span>
                              {!c.isActive && (
                                <span className="text-[11px] bg-slate-100 text-slate-500 px-2 py-0.5 rounded-full">
                                  Inactivo
                                </span>
                              )}
                              {c.isExpired && (
                                <span className="text-[11px] bg-red-50 text-red-700 px-2 py-0.5 rounded-full">
                                  Vencido
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500 mt-1">
                              Usos: <strong>{c.usedCount}</strong>
                              {c.maxUses ? ` / ${c.maxUses}` : ' (ilimitado)'}
                              {c.minPurchaseAmount
                                ? ` · Mínimo: ${formatMoney(c.minPurchaseAmount)}`
                                : ''}
                              {c.expiresAt ? ` · Vence: ${formatDate(c.expiresAt)}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleToggleCoupon(c)}
                            >
                              {c.isActive ? 'Desactivar' : 'Activar'}
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => void handleDeleteCoupon(c.id)}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* TAB 4: VERIFIED REVIEWS & CSV EXPORTS */}
            {activeTab === 'reviews' && (
              <section className="space-y-6">
                {/* Exportables CSV */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                    <h3 className="font-bold text-slate-900 text-sm">Reporte de Ventas (.csv)</h3>
                    <p className="text-xs text-slate-500">
                      Pedidos, estados, canales Manual/WhatsApp, cupones, subtotales y guías de envío.
                    </p>
                    <select
                      value={salesReportStatus}
                      onChange={(e) => setSalesReportStatus(e.target.value)}
                      className="w-full h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
                    >
                      <option value="">Todos los estados</option>
                      <option value="PAYMENT_VERIFIED">PAYMENT_VERIFIED</option>
                      <option value="DELIVERED">DELIVERED</option>
                      <option value="PENDING_PAYMENT">PENDING_PAYMENT</option>
                    </select>
                    <Button
                      size="sm"
                      className="w-full"
                      disabled={busy}
                      onClick={() =>
                        void downloadBlobEndpoint(
                          `/reports/sales.csv${salesReportStatus ? `?status=${salesReportStatus}` : ''}`,
                          `ventas-${selectedSlug}.csv`,
                        )
                      }
                    >
                      <Download className="size-3.5" /> Descargar Ventas CSV
                    </Button>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 flex flex-col justify-between">
                    <div className="space-y-2">
                      <h3 className="font-bold text-slate-900 text-sm">
                        Cartera de Clientes (.csv)
                      </h3>
                      <p className="text-xs text-slate-500">
                        Compradores RETAIL y WHOLESALE_B2B con total gastado (LTV), pedidos y contacto.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full"
                      disabled={busy}
                      onClick={() =>
                        void downloadBlobEndpoint(
                          '/reports/customers.csv',
                          `clientes-${selectedSlug}.csv`,
                        )
                      }
                    >
                      <Download className="size-3.5" /> Descargar Clientes CSV
                    </Button>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 flex flex-col justify-between">
                    <div className="space-y-2">
                      <h3 className="font-bold text-slate-900 text-sm">
                        Catálogo Completo (.csv)
                      </h3>
                      <p className="text-xs text-slate-500">
                        Exporta variantes, stock y tramos B2B en el formato exacto para reimportar.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full"
                      disabled={busy}
                      onClick={() =>
                        void downloadBlobEndpoint(
                          '/reports/catalog.csv',
                          `catalogo-${selectedSlug}.csv`,
                        )
                      }
                    >
                      <Download className="size-3.5" /> Descargar Catálogo CSV
                    </Button>
                  </div>
                </div>

                {/* Moderación de Reseñas Verificadas */}
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-100">
                    <h3 className="font-bold text-slate-900 text-sm">
                      Moderación de Reseñas Verificadas ({reviews.length})
                    </h3>
                  </div>
                  {reviews.length === 0 ? (
                    <p className="p-8 text-center text-sm text-slate-500">
                      Todavía no hay reseñas de compradores con pedidos entregados.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {reviews.map((rev) => (
                        <div
                          key={rev.id}
                          className="p-4 sm:px-6 flex flex-wrap items-start justify-between gap-4"
                        >
                          <div className="space-y-1 max-w-2xl">
                            <div className="flex items-center gap-2">
                              <span className="text-amber-500 font-bold text-xs">
                                {'★'.repeat(rev.rating)}
                                {'☆'.repeat(5 - rev.rating)}
                              </span>
                              <span className="font-bold text-xs text-slate-900">
                                {rev.product.name}
                              </span>
                              <span className="text-[11px] text-slate-400">
                                por {rev.customer.fullName} · {formatDate(rev.createdAt)}
                              </span>
                            </div>
                            <p className="text-xs text-slate-600">
                              {rev.comment || 'Sin comentario adicional.'}
                            </p>
                          </div>
                          <Button
                            size="xs"
                            variant={rev.isPublished ? 'outline' : 'default'}
                            disabled={busy}
                            onClick={() => void handleToggleReviewVisibility(rev)}
                          >
                            {rev.isPublished ? (
                              <>
                                <EyeOff className="size-3" /> Ocultar
                              </>
                            ) : (
                              <>
                                <Eye className="size-3" /> Publicar
                              </>
                            )}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
