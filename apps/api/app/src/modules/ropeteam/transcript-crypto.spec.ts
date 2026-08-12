import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import {
  decryptJson,
  encryptJson,
  secondPassRedact,
  transcriptCryptoConfigured,
} from './transcript-crypto.js';

const KEY = Buffer.alloc(32, 7).toString('base64');

describe('transcript crypto', () => {
  beforeAll(() => {
    process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY = KEY;
  });
  afterAll(() => {
    delete process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY;
  });

  it('round-trips, and the blob carries no plaintext', () => {
    const turns = [{ uuid: 'u1', ts: 't', role: 'user', text: 'const secretish = load();' }];
    const blob = encryptJson('org-a', turns);
    expect(JSON.stringify(blob)).not.toContain('secretish');
    expect(decryptJson('org-a', blob)).toEqual(turns);
  });

  it("one org's key never opens another org's rows", () => {
    const blob = encryptJson('org-a', { x: 1 });
    expect(() => decryptJson('org-b', blob)).toThrow();
  });

  it('fails closed when unconfigured', () => {
    delete process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY;
    expect(transcriptCryptoConfigured()).toBe(false);
    expect(() => encryptJson('org-a', {})).toThrow(/not configured/);
    process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY = KEY;
  });
});

describe('second-pass redaction — the server holds the line too', () => {
  const gone = (secret: string, text: string) => {
    const out = secondPassRedact(text);
    expect(out).not.toContain(secret);
    return out;
  };

  it('strips the shapes credentials actually take', () => {
    gone('sk-ant-api03-abcdefghij123456', 'key is sk-ant-api03-abcdefghij123456 ok');
    gone('ghp_abcdefghij1234567890', 'push with ghp_abcdefghij1234567890');
    gone('AKIAIOSFODNN7EXAMPLE', 'aws AKIAIOSFODNN7EXAMPLE region us-east-1');
    gone('hunter2hunter2', 'DB_PASSWORD=hunter2hunter2 in the env');
    const out = gone(
      'MIIEvQIBADANBg',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END RSA PRIVATE KEY-----',
    );
    expect(out).toContain('[redacted]');
  });

  it('keeps the key name and the surrounding prose — code survives', () => {
    const out = secondPassRedact('set DB_PASSWORD=abcdef123456 then run npm test');
    expect(out).toContain('DB_PASSWORD');
    expect(out).toContain('npm test');
    expect(secondPassRedact('const ok = verifyGuard(req);')).toBe('const ok = verifyGuard(req);');
  });
});
