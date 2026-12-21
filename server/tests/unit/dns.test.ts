import { describe, it, expect, vi } from 'vitest';
import { configureDns, resolveDnsServers } from '../../src/config/dns.js';

describe('DNS bootstrap configuration', () => {
  it('defaults to 8.8.8.8 and 1.1.1.1 in development when DNS_SERVERS is empty', () => {
    const setServers = vi.fn();
    const result = configureDns({
      dnsServers: '',
      nodeEnv: 'development',
      setServers,
    });

    expect(result).toEqual(['8.8.8.8', '1.1.1.1']);
    expect(setServers).toHaveBeenCalledWith(['8.8.8.8', '1.1.1.1']);
  });

  it('preserves system DNS in production when DNS_SERVERS is not set', () => {
    const setServers = vi.fn();
    const result = configureDns({
      dnsServers: '',
      nodeEnv: 'production',
      setServers,
    });

    expect(result).toBeNull();
    expect(setServers).not.toHaveBeenCalled();
  });

  it('parses comma-separated DNS_SERVERS and applies them in any environment', () => {
    const setServers = vi.fn();
    const result = configureDns({
      dnsServers: ' 9.9.9.9 , 1.0.0.1 ',
      nodeEnv: 'production',
      setServers,
    });

    expect(result).toEqual(['9.9.9.9', '1.0.0.1']);
    expect(setServers).toHaveBeenCalledWith(['9.9.9.9', '1.0.0.1']);
  });

  it('does not override system DNS in test mode when DNS_SERVERS is empty', () => {
    expect(resolveDnsServers('', 'test')).toBeNull();
  });
});
