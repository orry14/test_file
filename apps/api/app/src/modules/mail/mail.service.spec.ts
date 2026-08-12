import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import type { AppConfigService } from '../config/config.service.js';
import { MailService } from './mail.service.js';

/**
 * Minimal AppConfigService stand-in — MailService only ever reads `mail`, so
 * building the whole validated AppConfig here would test the schema, not the
 * service. The overrides are untyped on purpose: it lets a test express an
 * impossible-by-the-enum provider, which is precisely the case we want covered.
 */
function configService(over: Record<string, unknown> = {}): AppConfigService {
  const mail = {
    provider: 'console',
    fromAddress: 'no-reply@ropeteam.ai',
    fromName: 'Ropeteam',
    ses: { key: '', secret: '', region: 'us-east-1' },
    resend: { apiKey: '' },
    ...over,
  };
  return { mail } as unknown as AppConfigService;
}

/**
 * Replace global fetch with a recording stub. Every test in this file goes
 * through it: a spec that can reach api.resend.com is a spec that fails in CI
 * and, worse, one that could send real mail from someone's laptop.
 */
function stubFetch(status: number, body: unknown) {
  const mock = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }));
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

/** The (url, init) pair the service handed to fetch, with the body parsed back. */
function lastRequest(mock: ReturnType<typeof stubFetch>) {
  const [url, init] = mock.mock.calls[0];
  const headers = (init?.headers ?? {}) as Record<string, string>;
  return {
    url: String(url),
    method: init?.method,
    headers,
    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
  };
}

const OTP_MAIL = { to: 'dev@example.com', otp: '123456', expiresInSeconds: 600 };

describe('MailService', () => {
  const realFetch = global.fetch;
  const envKey = process.env.RESEND_API_KEY;

  beforeEach(() => {
    // The service falls back to RESEND_API_KEY when config is empty; unset it so
    // a developer's own key in the shell can't change what these tests assert.
    delete process.env.RESEND_API_KEY;
  });

  afterEach(() => {
    global.fetch = realFetch;
    if (envKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = envKey;
    jest.restoreAllMocks();
  });

  describe('console provider', () => {
    it('logs the OTP and resolves without sending anything', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const fetchMock = stubFetch(200, { id: 'should-not-be-called' });
      const svc = new MailService(configService({ provider: 'console' }));

      await expect(svc.sendOtp(OTP_MAIL)).resolves.toBeUndefined();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain('123456');
    });
  });

  describe('resend provider', () => {
    function resendService() {
      return new MailService(configService({ provider: 'resend', resend: { apiKey: 'test-key' } }));
    }

    it('POSTs the OTP to the Resend API with the bearer key and both bodies', async () => {
      const fetchMock = stubFetch(200, { id: 'msg-abc' });
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      await resendService().sendOtp(OTP_MAIL);

      const req = lastRequest(fetchMock);
      expect(req.url).toBe('https://api.resend.com/emails');
      expect(req.method).toBe('POST');
      expect(req.headers.Authorization).toBe('Bearer test-key');
      expect(req.headers['Content-Type']).toBe('application/json');
      expect(req.body.from).toBe('Ropeteam <no-reply@ropeteam.ai>');
      expect(req.body.to).toEqual(['dev@example.com']);
      expect(req.body.subject).toBe('Your Ropeteam sign-in code');
      expect(String(req.body.text)).toContain('123456');
      expect(String(req.body.html)).toContain('123456');
    });

    it('renders the same OTP copy the SES path renders (one message, three transports)', async () => {
      const fetchMock = stubFetch(200, { id: 'msg-abc' });
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      await resendService().sendOtp({ ...OTP_MAIL, expiresInSeconds: 600 });

      const req = lastRequest(fetchMock);
      // 600s must read as "10 minutes", not "600 seconds" — the humanising is
      // in the shared renderer, so this guards every provider at once.
      expect(String(req.body.text)).toContain('10 minutes');
      expect(String(req.body.text)).not.toContain('Lead');
    });

    it('throws with the HTTP status and the Resend error body on a non-2xx', async () => {
      stubFetch(422, { message: 'The ropeteam.ai domain is not verified' });
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      await expect(resendService().sendOtp(OTP_MAIL)).rejects.toThrow(
        /Resend send failed \(422\).*not verified/,
      );
    });

    it('aborts a hung send instead of pinning the request that triggered it', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      // A fetch that never settles until its signal aborts — i.e. exactly what a
      // black-holed connection to Resend looks like from inside the auth flow.
      global.fetch = ((_url: string | URL | Request, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })) as unknown as typeof fetch;
      jest.useFakeTimers();

      const pending = resendService().sendOtp(OTP_MAIL);
      jest.advanceTimersByTime(10_000);

      await expect(pending).rejects.toThrow(/timed out after 10000ms/);
      jest.useRealTimers();
    });

    it('fails with an actionable message when the API key is missing', async () => {
      stubFetch(200, { id: 'msg-abc' });
      const svc = new MailService(configService({ provider: 'resend' }));

      await expect(svc.sendOtp(OTP_MAIL)).rejects.toThrow(/RESEND_API_KEY/);
    });

    it('routes generic emails through the same transport as OTPs', async () => {
      const fetchMock = stubFetch(200, { id: 'msg-def' });
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      await resendService().sendEmail({
        to: 'lead@example.com',
        subject: 'Weekly digest',
        textBody: 'plain',
        htmlBody: '<p>rich</p>',
      });

      const req = lastRequest(fetchMock);
      expect(req.url).toBe('https://api.resend.com/emails');
      expect(req.body.subject).toBe('Weekly digest');
      expect(req.body.text).toBe('plain');
      expect(req.body.html).toBe('<p>rich</p>');
    });
  });

  describe('unknown provider', () => {
    it('throws rather than silently dropping mail, on both entry points', async () => {
      const svc = new MailService(configService({ provider: 'smtp' }));

      await expect(svc.sendOtp(OTP_MAIL)).rejects.toThrow('Unknown mail provider "smtp"');
      await expect(
        svc.sendEmail({ to: 'a@b.com', subject: 's', textBody: 't', htmlBody: '<p>h</p>' }),
      ).rejects.toThrow('Unknown mail provider "smtp"');
    });
  });
});
