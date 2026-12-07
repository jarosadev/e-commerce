import { DomainsService } from '../../modules/domains/domains.service';

export interface DynamicCorsOptions {
  frontendUrl: string;
  platformBaseDomain: string;
  domainsService: Pick<DomainsService, 'isAllowedCustomOrigin'>;
}

export function createDynamicCorsOriginValidator(options: DynamicCorsOptions) {
  const baseHost = options.platformBaseDomain.toLowerCase().split(':')[0].replace(/\.+$/, '');
  const allowedExact = new Set<string>([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    options.frontendUrl.replace(/\/+$/, ''),
  ]);

  return (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    if (!origin) {
      callback(null, true);
      return;
    }

    const normalizedOrigin = origin.replace(/\/+$/, '');
    if (allowedExact.has(normalizedOrigin)) {
      callback(null, true);
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(normalizedOrigin);
    } catch {
      callback(null, false);
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      callback(null, false);
      return;
    }

    const hostname = parsed.hostname.toLowerCase();

    // 1. Subdominios de desarrollo (*.localhost)
    if (/^[a-z0-9-]+\.localhost$/i.test(hostname)) {
      callback(null, true);
      return;
    }

    // 2. Subdominios de plataforma (*.vendexa.app)
    if (
      baseHost !== 'localhost' &&
      (hostname === baseHost ||
        (hostname.endsWith(`.${baseHost}`) &&
          !hostname.slice(0, -`.${baseHost}`.length).includes('.')))
    ) {
      callback(null, true);
      return;
    }

    // 3. Dominios propios verificados (cacheados en Redis)
    options.domainsService
      .isAllowedCustomOrigin(hostname)
      .then((allowed) => callback(null, allowed))
      .catch(() => callback(null, false));
  };
}
