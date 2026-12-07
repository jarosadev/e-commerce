import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const PLATFORM_BASE_HOST = (process.env.NEXT_PUBLIC_PLATFORM_BASE_DOMAIN || 'localhost')
  .toLowerCase()
  .split(':')[0]
  .replace(/\.+$/, '');

const RESERVED_SUBDOMAINS = new Set(['www', 'admin', 'panel', 'api', 'auth']);

export function middleware(request: NextRequest) {
  const rawHost = request.headers.get('host');
  if (!rawHost) {
    return NextResponse.next();
  }

  const hostWithoutPort = rawHost.toLowerCase().split(':')[0].replace(/\.+$/, '');
  const url = request.nextUrl.clone();

  // 1. Plataforma central (localhost, 127.0.0.1 o dominio raíz)
  if (
    hostWithoutPort === 'localhost' ||
    hostWithoutPort === '127.0.0.1' ||
    hostWithoutPort === PLATFORM_BASE_HOST ||
    hostWithoutPort === `www.${PLATFORM_BASE_HOST}`
  ) {
    return NextResponse.next();
  }

  // 2. Panel SuperAdmin en subdominio admin.*
  if (hostWithoutPort.startsWith('admin.')) {
    url.pathname = `/superadmin${url.pathname === '/' ? '' : url.pathname}`;
    return NextResponse.rewrite(url, {
      request: { headers: new Headers(request.headers) },
    });
  }

  // 3. Subdominios de tienda (<slug>.localhost o <slug>.<PLATFORM_BASE_HOST>)
  const suffixLocal = '.localhost';
  const suffixPlatform = `.${PLATFORM_BASE_HOST}`;

  if (hostWithoutPort.endsWith(suffixLocal) || hostWithoutPort.endsWith(suffixPlatform)) {
    const suffix = hostWithoutPort.endsWith(suffixLocal) ? suffixLocal : suffixPlatform;
    const slug = hostWithoutPort.slice(0, -suffix.length);
    if (slug && !slug.includes('.') && !RESERVED_SUBDOMAINS.has(slug)) {
      url.pathname = `/store/${slug}${url.pathname === '/' ? '' : url.pathname}`;
      const requestHeaders = new Headers(request.headers);
      requestHeaders.set('x-tenant-host', rawHost);
      return NextResponse.rewrite(url, {
        request: { headers: requestHeaders },
      });
    }
    return NextResponse.next();
  }

  // 4. Dominio propio personalizado (ej. www.mimarca.com o tienda.mimarca.com)
  url.pathname = `/store/${hostWithoutPort}${url.pathname === '/' ? '' : url.pathname}`;
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-tenant-host', hostWithoutPort);
  return NextResponse.rewrite(url, {
    request: { headers: requestHeaders },
  });
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
