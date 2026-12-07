import { Suspense } from 'react';
import { headers } from 'next/headers';
import {
  StorefrontExperience,
  type StorefrontConfig,
  type StorefrontProduct,
} from '@/components/storefront/StorefrontExperience';

async function StoreContent({ paramsPromise }: { paramsPromise: Promise<{ domain: string }> }) {
  const params = await paramsPromise;
  const domain = params.domain;
  const headersList = await headers();
  const isCustomHostname = domain.includes('.');
  const tenantHost =
    headersList.get('x-tenant-host') || (isCustomHostname ? domain : `${domain}.localhost:3000`);
  const reqHeaders: Record<string, string> = {
    'x-tenant-host': tenantHost,
    'Content-Type': 'application/json',
    ...(!isCustomHostname ? { 'x-tenant-slug': domain } : {}),
  };

  const apiBase = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(
    /\/+$/,
    '',
  );

  const [configRes, productsRes] = await Promise.all([
    fetch(`${apiBase}/storefront/config`, {
      headers: reqHeaders,
      cache: 'no-store',
    }),
    fetch(`${apiBase}/storefront/products?limit=40`, {
      headers: reqHeaders,
      cache: 'no-store',
    }),
  ]);

  if (!configRes.ok || !productsRes.ok) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-8">
        <div className="max-w-md bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-2">
          <h1 className="text-xl font-bold text-slate-900">Tienda no disponible</h1>
          <p className="text-sm text-slate-500">
            No se pudo cargar el catálogo de <strong>{domain}</strong> (HTTP {configRes.status}).
          </p>
        </div>
      </div>
    );
  }

  const config = (await configRes.json()) as StorefrontConfig;
  const productsData = (await productsRes.json()) as { items?: StorefrontProduct[] };

  return (
    <StorefrontExperience
      domain={domain}
      config={config}
      initialProducts={productsData.items ?? []}
    />
  );
}

export default function StorefrontPage(props: { params: Promise<{ domain: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
          Cargando tienda...
        </div>
      }
    >
      <StoreContent paramsPromise={props.params} />
    </Suspense>
  );
}
