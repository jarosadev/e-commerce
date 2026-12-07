import { Injectable } from '@nestjs/common';
import { promises as dns } from 'dns';

export const DNS_RESOLVER_TOKEN = 'DNS_RESOLVER_TOKEN';

export interface DnsResolverAdapter {
  resolveTxt(hostname: string): Promise<string[]>;
  resolveCname(hostname: string): Promise<string[]>;
}

@Injectable()
export class NodeDnsResolverAdapter implements DnsResolverAdapter {
  async resolveTxt(hostname: string): Promise<string[]> {
    try {
      const records = await dns.resolveTxt(hostname);
      return records.map((chunks) => chunks.join(''));
    } catch {
      return [];
    }
  }

  async resolveCname(hostname: string): Promise<string[]> {
    try {
      const records = await dns.resolveCname(hostname);
      return records.map((host) => host.toLowerCase().replace(/\.+$/, ''));
    } catch {
      return [];
    }
  }
}
