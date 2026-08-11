import { beforeEach, describe, expect, it } from '@jest/globals';
import { AppConfigService } from '../config/config.service.js';
import { BitbucketTokenCryptoService } from './bitbucket-token-crypto.service.js';

const HEX_KEY = '0'.repeat(64);

function serviceWithKey(key: string): BitbucketTokenCryptoService {
  const cfg = { bitbucket: { tokenEncryptionKey: key } } as unknown as AppConfigService;
  return new BitbucketTokenCryptoService(cfg);
}

describe('BitbucketTokenCryptoService', () => {
  let crypto: BitbucketTokenCryptoService;

  beforeEach(() => {
    crypto = serviceWithKey(HEX_KEY);
  });

  it('round-trips a value through encrypt/decrypt', () => {
    const secret = 'bitbucket-refresh-token-xyz';
    const enc = crypto.encrypt(secret);
    expect(enc).not.toContain(secret);
    expect(crypto.decrypt(enc)).toBe(secret);
  });

  it('produces a different ciphertext each time (random IV)', () => {
    expect(crypto.encrypt('same')).not.toBe(crypto.encrypt('same'));
  });

  it('accepts a base64-encoded key as well as hex', () => {
    const base64Key = Buffer.alloc(32, 7).toString('base64');
    const svc = serviceWithKey(base64Key);
    expect(svc.decrypt(svc.encrypt('hello'))).toBe('hello');
  });

  it('rejects a malformed payload', () => {
    expect(() => crypto.decrypt('not-a-valid-payload')).toThrow(/Malformed/);
  });

  it('rejects a tampered ciphertext (auth tag mismatch)', () => {
    const [iv, tag, data] = crypto.encrypt('secret').split('.');
    const flipped = data[0] === 'A' ? `B${data.slice(1)}` : `A${data.slice(1)}`;
    expect(() => crypto.decrypt([iv, tag, flipped].join('.'))).toThrow();
  });

  it('throws when no key is configured', () => {
    expect(() => serviceWithKey('').encrypt('x')).toThrow(/not configured/);
  });

  it('throws when the key is the wrong length', () => {
    expect(() => serviceWithKey('abcd').encrypt('x')).toThrow(/32 bytes/);
  });
});
