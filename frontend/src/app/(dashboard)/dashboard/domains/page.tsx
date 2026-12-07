'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  Copy,
  Globe,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { DashboardNav, type DashboardStoreOption } from '@/components/dashboard/DashboardNav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import apiClient from '@/lib/api-client';
import { extractErrorMessage, formatDate } from '@/lib/format';

interface CustomDomainItem {
  id: string;
  hostname: string;
  verificationToken: string;
  isVerified: boolean;
  sslActive: boolean;
  verifiedAt: string | null;
  createdAt: string;
  dnsInstructions: {
    cnameRecord: { type: string; host: string; target: string };
    txtRecord: { type: string; host: string; value: string };
    providerMode: string;
  };
}

interface DomainsResponse {
  defaultSubdomain: string;
  cnameTarget: string;
  items: CustomDomainItem[];
}

interface TeamMemberItem {
  id: string;
  userId: string;
  role: 'OWNER' | 'ADMIN' | 'STAFF';
  isPrimaryOwner: boolean;
  createdAt: string;
  user: {
    id: string;
    email: string;
    fullName: string;
    role: string;
    isActive: boolean;
  };
}

interface TeamMembersResponse {
  maxStaff: number;
  currentCount: number;
  planName: string | null;
  items: TeamMemberItem[];
}

export default function DashboardDomainsAndTeamPage() {
  const [stores, setStores] = useState<DashboardStoreOption[]>([]);
  const [selectedSlug, setSelectedSlug] = useState('');

  const [domainsData, setDomainsData] = useState<DomainsResponse | null>(null);
  const [newHostname, setNewHostname] = useState('');
  const [domainUpgradeMsg, setDomainUpgradeMsg] = useState<string | null>(null);

  const [teamData, setTeamData] = useState<TeamMembersResponse | null>(null);
  const [staffEmail, setStaffEmail] = useState('');
  const [staffName, setStaffName] = useState('');
  const [staffRole, setStaffRole] = useState<'STAFF' | 'ADMIN'>('STAFF');
  const [staffPassword, setStaffPassword] = useState('');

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

  const loadPageData = useCallback(async (slug: string) => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    const headers = { 'x-tenant-slug': slug };

    try {
      const [domRes, teamRes] = await Promise.all([
        apiClient.get<DomainsResponse>('/domains', { headers }),
        apiClient.get<TeamMembersResponse>('/tenants/current/members', { headers }),
      ]);
      setDomainsData(domRes.data);
      setTeamData(teamRes.data);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudieron cargar los dominios y el equipo.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const list = await loadStores();
        if (active && list.length > 0) {
          await loadPageData(list[0].slug);
        } else if (active) {
          setLoading(false);
        }
      } catch (err) {
        if (active) {
          setError(extractErrorMessage(err, 'Inicia sesión para gestionar dominios y equipo.'));
          setLoading(false);
        }
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [loadStores, loadPageData]);

  const handleSelectStore = (slug: string) => {
    setSelectedSlug(slug);
    setDomainUpgradeMsg(null);
    void loadPageData(slug);
  };

  const copyText = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(`Copiado al portapapeles: ${value}`);
      setTimeout(() => setFeedback(null), 2500);
    } catch {
      // ignore clipboard errors in non-HTTPS contexts
    }
  };

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    setDomainUpgradeMsg(null);
    try {
      await apiClient.post(
        '/domains',
        { hostname: newHostname.trim() },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setNewHostname('');
      setFeedback('Dominio registrado. Configura los registros DNS y pulsa "Verificar DNS & SSL".');
      await loadPageData(selectedSlug);
    } catch (err) {
      const msg = extractErrorMessage(err, 'No se pudo agregar el dominio personalizado.');
      if (msg.includes('allowCustomDomain') || msg.includes('plan')) {
        setDomainUpgradeMsg(msg);
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyDomain = async (domainId: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiClient.post<{
        hostname: string;
        isVerified: boolean;
        sslActive: boolean;
        diagnostics: { txtVerified: boolean; cnameVerified: boolean };
      }>(`/domains/${domainId}/verify`, {}, { headers: { 'x-tenant-slug': selectedSlug } });

      if (res.data.isVerified) {
        setFeedback(
          `¡Dominio ${res.data.hostname} verificado! Certificado SSL automático ${res.data.sslActive ? 'activo' : 'en emisión'}.`,
        );
      } else {
        setError(
          `DNS aún no propagado para ${res.data.hostname} (TXT: ${res.data.diagnostics.txtVerified ? 'OK' : 'Pendiente'}, CNAME: ${res.data.diagnostics.cnameVerified ? 'OK' : 'Pendiente'}).`,
        );
      }
      await loadPageData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'Error al verificar registros DNS.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDomain = async (domainId: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.delete(`/domains/${domainId}`, {
        headers: { 'x-tenant-slug': selectedSlug },
      });
      setFeedback('Dominio propio desvinculado.');
      await loadPageData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo eliminar el dominio.'));
    } finally {
      setBusy(false);
    }
  };

  const handleInviteStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await apiClient.post(
        '/tenants/current/members',
        {
          email: staffEmail.trim(),
          fullName: staffName.trim(),
          role: staffRole,
          ...(staffPassword.trim() ? { temporaryPassword: staffPassword.trim() } : {}),
        },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setStaffEmail('');
      setStaffName('');
      setStaffPassword('');
      setFeedback('Colaborador invitado y agregado al equipo de la tienda.');
      await loadPageData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo invitar al colaborador.'));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRole = async (member: TeamMemberItem) => {
    if (!selectedSlug || member.isPrimaryOwner) return;
    const nextRole = member.role === 'ADMIN' ? 'STAFF' : 'ADMIN';
    setBusy(true);
    setError(null);
    try {
      await apiClient.patch(
        `/tenants/current/members/${member.id}`,
        { role: nextRole },
        { headers: { 'x-tenant-slug': selectedSlug } },
      );
      setFeedback(`Rol actualizado a ${nextRole}.`);
      await loadPageData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo actualizar el rol del miembro.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    if (!selectedSlug) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.delete(`/tenants/current/members/${memberId}`, {
        headers: { 'x-tenant-slug': selectedSlug },
      });
      setFeedback('Colaborador removido de la tienda.');
      await loadPageData(selectedSlug);
    } catch (err) {
      setError(extractErrorMessage(err, 'No se pudo remover al colaborador.'));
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
        onRefresh={() => void loadPageData(selectedSlug)}
      />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-8">
        <div>
          <h2 className="text-2xl font-extrabold text-slate-900">
            Dominios Propios + SSL & Equipo de Tienda
          </h2>
          <p className="text-sm text-slate-500">
            Conecta tu dominio corporativo con certificado HTTPS automático y delega operación a tu staff.
          </p>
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
            Cargando dominios y colaboradores...
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            {/* DOMINIOS PERSONALIZADOS + SSL */}
            <section className="lg:col-span-7 space-y-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-bold text-slate-900 flex items-center gap-2">
                    <Globe className="size-4 text-indigo-600" /> Dominios de la Tienda
                  </h3>
                  {domainsData && (
                    <span className="text-xs font-mono bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg">
                      Subdominio gratis: {domainsData.defaultSubdomain}
                    </span>
                  )}
                </div>

                {domainUpgradeMsg && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <Lock className="size-4 text-amber-600 mt-0.5 shrink-0" />
                      <p className="text-xs text-amber-900">{domainUpgradeMsg}</p>
                    </div>
                    <Link href="/dashboard">
                      <Button size="xs">Actualizar a Pro</Button>
                    </Link>
                  </div>
                )}

                <form onSubmit={handleAddDomain} className="flex gap-2">
                  <Input
                    required
                    placeholder="www.mimarca.com"
                    value={newHostname}
                    onChange={(e) => setNewHostname(e.target.value)}
                  />
                  <Button type="submit" disabled={busy}>
                    <Plus className="size-4" /> Conectar dominio
                  </Button>
                </form>

                {domainsData && domainsData.items.length === 0 ? (
                  <p className="text-xs text-slate-500 pt-2">
                    Aún no has vinculado un dominio propio. Tu tienda ya opera en{' '}
                    <strong>{domainsData.defaultSubdomain}</strong>.
                  </p>
                ) : (
                  <div className="space-y-4 pt-2">
                    {domainsData?.items.map((dom) => (
                      <div
                        key={dom.id}
                        className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/70"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-mono font-bold text-sm text-slate-900">
                              {dom.hostname}
                            </p>
                            <div className="flex items-center gap-2 mt-1">
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                                  dom.isVerified
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-amber-50 text-amber-700 border-amber-200'
                                }`}
                              >
                                {dom.isVerified ? 'DNS Verificado' : 'Pendiente DNS'}
                              </span>
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${
                                  dom.sslActive
                                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                    : 'bg-slate-100 text-slate-500 border-slate-200'
                                }`}
                              >
                                <ShieldCheck className="size-3" />
                                {dom.sslActive ? 'SSL HTTPS Activo' : 'SSL Pendiente'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleVerifyDomain(dom.id)}
                            >
                              <RefreshCw className="size-3" /> Verificar DNS & SSL
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => void handleDeleteDomain(dom.id)}
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          </div>
                        </div>

                        {/* Tabla DNS CNAME + TXT */}
                        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2 text-[11px]">
                          <p className="font-bold text-slate-700 uppercase">
                            Registros DNS requeridos en tu proveedor (Cloudflare / GoDaddy / Namecheap):
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center border-t border-slate-100 pt-2">
                            <span className="sm:col-span-2 font-mono font-bold text-indigo-700">
                              CNAME
                            </span>
                            <span className="sm:col-span-4 font-mono truncate">
                              {dom.dnsInstructions.cnameRecord.host}
                            </span>
                            <span className="sm:col-span-5 font-mono text-slate-600 truncate">
                              → {dom.dnsInstructions.cnameRecord.target}
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyText(dom.dnsInstructions.cnameRecord.target)}
                              className="sm:col-span-1 text-slate-400 hover:text-slate-700 justify-self-end"
                            >
                              <Copy className="size-3.5" />
                            </button>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center border-t border-slate-100 pt-2">
                            <span className="sm:col-span-2 font-mono font-bold text-emerald-700">
                              TXT
                            </span>
                            <span className="sm:col-span-4 font-mono truncate">
                              {dom.dnsInstructions.txtRecord.host}
                            </span>
                            <span className="sm:col-span-5 font-mono text-slate-600 truncate">
                              {dom.dnsInstructions.txtRecord.value}
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyText(dom.dnsInstructions.txtRecord.value)}
                              className="sm:col-span-1 text-slate-400 hover:text-slate-700 justify-self-end"
                            >
                              <Copy className="size-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* EQUIPO / STAFF RBAC */}
            <section className="lg:col-span-5 space-y-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-bold text-slate-900 flex items-center gap-2">
                    <Users className="size-4 text-emerald-600" /> Equipo & Colaboradores
                  </h3>
                  {teamData && (
                    <span className="text-xs font-semibold bg-slate-100 text-slate-700 px-2.5 py-0.5 rounded-full">
                      {teamData.currentCount} / {teamData.maxStaff} asientos
                    </span>
                  )}
                </div>

                <form onSubmit={handleInviteStaff} className="space-y-2.5">
                  <Input
                    required
                    placeholder="Nombre del colaborador *"
                    value={staffName}
                    onChange={(e) => setStaffName(e.target.value)}
                  />
                  <Input
                    required
                    type="email"
                    placeholder="correo@tuempresa.com *"
                    value={staffEmail}
                    onChange={(e) => setStaffEmail(e.target.value)}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={staffRole}
                      onChange={(e) => setStaffRole(e.target.value as 'STAFF' | 'ADMIN')}
                      className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700"
                    >
                      <option value="STAFF">STAFF (Pedidos y Catálogo)</option>
                      <option value="ADMIN">ADMIN (Operación completa)</option>
                    </select>
                    <Input
                      type="password"
                      placeholder="Clave inicial (opcional)"
                      value={staffPassword}
                      onChange={(e) => setStaffPassword(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={busy} className="w-full">
                    <UserPlus className="size-3.5" /> Invitar Colaborador
                  </Button>
                </form>

                <div className="divide-y divide-slate-100 border-t border-slate-100 pt-2">
                  {teamData?.items.map((member) => (
                    <div
                      key={member.id}
                      className="py-3 flex items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <p className="font-bold text-slate-900 flex items-center gap-1.5">
                          {member.user.fullName}
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                            {member.role}
                          </span>
                        </p>
                        <p className="text-slate-500">{member.user.email}</p>
                        <p className="text-[10px] text-slate-400">
                          Desde {formatDate(member.createdAt)}
                        </p>
                      </div>

                      {member.isPrimaryOwner ? (
                        <span className="text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-1">
                          <CheckCircle2 className="size-3.5" /> Titular
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void handleToggleRole(member)}
                          >
                            {member.role === 'ADMIN' ? 'Pasar a STAFF' : 'Pasar a ADMIN'}
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => void handleRemoveMember(member.id)}
                          >
                            <Trash2 className="size-3" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
