import { describe, expect, it } from 'vitest';
import { isBlockedIp, parseIpv6, validateTargetUrl } from '@/lib/search/ssrf';

describe('SSRF address blocking', () => {
  it('blocks private, loopback, link-local, metadata and reserved IPv4 ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
      '192.0.2.5',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it('allows public IPv4 addresses', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1']) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });

  it('blocks internal IPv6 forms and IPv4-mapped private addresses', () => {
    for (const ip of [
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12:3456::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.1.2.3',
      '64:ff9b::a00:1',
      '2001:db8::1',
      '2002:7f00:1::1',
      'not-an-ip',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it('allows public IPv6 addresses', () => {
    expect(isBlockedIp('2606:4700:4700::1111')).toBe(false);
    expect(isBlockedIp('2001:4860:4860::8888')).toBe(false);
  });

  it('parses IPv6 literals', () => {
    expect(parseIpv6('::1')?.slice(-1)[0]).toBe(1);
    expect(parseIpv6('::ffff:127.0.0.1')).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 127, 0, 0, 1]);
    expect(parseIpv6('2606:4700:4700::1111')).toHaveLength(16);
    expect(parseIpv6('zzzz::1')).toBeNull();
  });
});

describe('validateTargetUrl', () => {
  it('accepts normal public http(s) URLs', () => {
    expect(validateTargetUrl('https://example.com/news/article?id=1')?.hostname).toBe('example.com');
    expect(validateTargetUrl('http://example.com/')?.protocol).toBe('http:');
  });

  it('rejects unsafe protocols, credentials, odd ports and internal hosts', () => {
    for (const raw of [
      'ftp://example.com/file',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'gopher://example.com/',
      'https://user:pass@example.com/',
      'https://example.com:8443/',
      'https://example.com:6379/',
      'http://localhost/',
      'http://localhost:3000/',
      'http://127.0.0.1/admin',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://service.internal/',
      'http://printer.local/',
      'http://intranet/',
      'not a url',
    ]) {
      expect(validateTargetUrl(raw), raw).toBeNull();
    }
  });

  it('rejects private IPv4 literals even when they look public with trailing dot forms', () => {
    expect(validateTargetUrl('http://10.0.0.5/')).toBeNull();
    expect(validateTargetUrl('https://[fd00::1]/')).toBeNull();
  });
});
