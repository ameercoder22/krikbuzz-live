import dns from 'node:dns';
import { env } from './env.js';

const DEFAULT_DEV_DNS_SERVERS = ['8.8.8.8', '1.1.1.1'];

export interface ConfigureDnsOptions {
  dnsServers?: string;
  nodeEnv?: string;
  setServers?: (servers: string[]) => void;
}

/**
 * Resolves which DNS servers should be applied to Node's resolver:
 * - Explicit DNS_SERVERS (comma-separated) is always honored.
 * - In development with no DNS_SERVERS set, defaults to 8.8.8.8 and 1.1.1.1
 *   to avoid Windows/Node falling back to 127.0.0.1 for Atlas SRV lookups.
 * - In production or test with no DNS_SERVERS set, returns null so the host's
 *   normal system DNS configuration is preserved.
 */
export function resolveDnsServers(dnsServers: string, nodeEnv: string): string[] | null {
  const explicit = dnsServers
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (explicit.length > 0) {
    return explicit;
  }

  if (nodeEnv === 'development') {
    return [...DEFAULT_DEV_DNS_SERVERS];
  }

  return null;
}

export function configureDns(options: ConfigureDnsOptions = {}): string[] | null {
  const dnsServers = options.dnsServers ?? env.DNS_SERVERS;
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const setServers = options.setServers ?? ((servers: string[]) => dns.setServers(servers));

  const resolved = resolveDnsServers(dnsServers, nodeEnv);
  if (resolved) {
    setServers(resolved);
  }
  return resolved;
}

// Execute at module load before any Mongoose/MongoDB module imports or SRV lookups.
if (env.NODE_ENV !== 'test' && !process.env.VITEST) {
  configureDns();
}
