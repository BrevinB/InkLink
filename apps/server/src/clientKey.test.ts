import { describe, expect, it } from 'vitest';
import { clientKey } from './clientKey.js';

const req = { ip: '172.16.0.2', headers: { 'fly-client-ip': '203.0.113.9' } };

describe('clientKey', () => {
  it('separates players behind the Fly proxy', () => {
    expect(clientKey(req, true)).toBe('203.0.113.9');
  });
  it('ignores a forgeable header when not on Fly', () => {
    expect(clientKey(req, false)).toBe('172.16.0.2');
  });
  it('falls back to the socket address', () => {
    expect(clientKey({ ip: '10.0.0.1', headers: {} }, true)).toBe('10.0.0.1');
  });
});
