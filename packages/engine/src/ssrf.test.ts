import { describe, expect, it } from 'vitest';
import { isPrivateIp, isPublicUrl } from './ssrf';

describe('outbound address check', () => {
  it('knows private, loopback, metadata and mapped addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1'])
      expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111'])
      expect(isPrivateIp(ip), ip).toBe(false);
  });
  it('refuses private hosts and non-web schemes without asking DNS', async () => {
    const env = process.env.FETCH_ALLOW_PRIVATE;
    delete process.env.FETCH_ALLOW_PRIVATE;
    for (const u of ['http://localhost/x', 'http://127.0.0.1:5432', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'file:///etc/passwd', 'ftp://example.com', 'http://db.internal/'])
      expect(await isPublicUrl(new URL(u)), u).toBe(false);
    expect(await isPublicUrl(new URL('https://8.8.8.8/'))).toBe(true);
    process.env.FETCH_ALLOW_PRIVATE = env;
  });
});
