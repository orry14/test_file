import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BadRequestException,
  Logger,
  NotFoundException,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import type { AppConfigService } from '../config/config.service.js';
import { MailSuppressionStore } from '../mail/suppression.store.js';
import { ResendWebhookController } from './resend-webhook.controller.js';
import { verifySvixSignature, SVIX_TOLERANCE_SECONDS } from './svix-signature.js';

/** A realistic signing secret: `whsec_` + base64 key bytes, like Resend issues. */
const KEY_BYTES = Buffer.from('a-32-byte-webhook-signing-secret');
const SECRET = `whsec_${KEY_BYTES.toString('base64')}`;

const MSG_ID = 'msg_2h4WlLJmVhIfLOsDDIvTmqiCLK1';

/** Sign `body` exactly the way Svix/Resend does. */
function sign(body: string, id = MSG_ID, timestamp = nowSeconds(), secret = SECRET): string {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const mac = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return `v1,${mac}`;
}

function nowSeconds(): string {
  return String(Math.floor(Date.now() / 1000));
}

function request(body: string): RawBodyRequest<Request> {
  return { rawBody: Buffer.from(body) } as RawBodyRequest<Request>;
}

function bounceEvent(to: string | string[] = 'Jane@Acme.com'): string {
  return JSON.stringify({
    type: 'email.bounced',
    created_at: '2026-07-20T12:00:00.000Z',
    data: { to, bounce: { message: 'mailbox does not exist', type: 'Permanent' } },
  });
}

interface Harness {
  controller: ResendWebhookController;
  store: MailSuppressionStore;
}

function build(secret: string = SECRET): Harness {
  const store = new MailSuppressionStore();
  const cfg = { resendWebhookSecret: secret } as unknown as AppConfigService;
  return { controller: new ResendWebhookController(cfg, store), store };
}

describe('verifySvixSignature', () => {
  const base = (over: Record<string, unknown> = {}) => ({
    secret: SECRET,
    id: MSG_ID,
    timestamp: nowSeconds(),
    signature: '',
    payload: Buffer.from('{}'),
    ...over,
  });

  it('accepts a correctly signed payload', () => {
    const ts = nowSeconds();
    expect(verifySvixSignature(base({ timestamp: ts, signature: sign('{}', MSG_ID, ts) }))).toBe(
      true,
    );
  });

  it('accepts when any one space-separated v1 candidate matches (secret rotation)', () => {
    const ts = nowSeconds();
    const good = sign('{}', MSG_ID, ts);
    const stale = `v1,${Buffer.from('not-the-right-mac-at-all-here').toString('base64')}`;
    expect(verifySvixSignature(base({ timestamp: ts, signature: `${stale} ${good}` }))).toBe(true);
  });

  it('rejects a signature minted with a different secret', () => {
    const ts = nowSeconds();
    const other = `whsec_${Buffer.from('a-completely-different-secret!!!').toString('base64')}`;
    expect(
      verifySvixSignature(base({ timestamp: ts, signature: sign('{}', MSG_ID, ts, other) })),
    ).toBe(false);
  });

  it('rejects when the body was tampered with after signing', () => {
    const ts = nowSeconds();
    expect(
      verifySvixSignature(
        base({
          timestamp: ts,
          signature: sign('{"a":1}', MSG_ID, ts),
          payload: Buffer.from('{"a":2}'),
        }),
      ),
    ).toBe(false);
  });

  it('rejects a stale timestamp even when the MAC is valid — replay protection', () => {
    const stale = String(Math.floor(Date.now() / 1000) - SVIX_TOLERANCE_SECONDS - 60);
    expect(
      verifySvixSignature(base({ timestamp: stale, signature: sign('{}', MSG_ID, stale) })),
    ).toBe(false);
  });

  it('rejects a far-future timestamp the same way', () => {
    const future = String(Math.floor(Date.now() / 1000) + SVIX_TOLERANCE_SECONDS + 60);
    expect(
      verifySvixSignature(base({ timestamp: future, signature: sign('{}', MSG_ID, future) })),
    ).toBe(false);
  });

  it('rejects non-v1 candidates and garbage headers outright', () => {
    const ts = nowSeconds();
    const mac = sign('{}', MSG_ID, ts).slice('v1,'.length);
    expect(verifySvixSignature(base({ timestamp: ts, signature: `v2,${mac}` }))).toBe(false);
    expect(verifySvixSignature(base({ timestamp: ts, signature: 'not-a-signature' }))).toBe(false);
    expect(verifySvixSignature(base({ timestamp: 'yesterday', signature: `v1,${mac}` }))).toBe(
      false,
    );
  });
});

describe('ResendWebhookController', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
  });

  it('answers 404 when no webhook secret is configured — the endpoint does not exist', async () => {
    const { controller } = build('');
    const body = bounceEvent();
    await expect(
      controller.handleResend(request(body), MSG_ID, nowSeconds(), sign(body)),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects an invalid signature with 401 and stores nothing', async () => {
    const { controller, store } = build();
    const body = bounceEvent();
    await expect(
      controller.handleResend(request(body), MSG_ID, nowSeconds(), 'v1,AAAAinvalidAAAA='),
    ).rejects.toThrow(UnauthorizedException);
    expect(await store.get('jane@acme.com')).toBeNull();
  });

  it('rejects a replayed (stale) delivery with 401', async () => {
    const { controller } = build();
    const body = bounceEvent();
    const stale = String(Math.floor(Date.now() / 1000) - 6 * 60);
    await expect(
      controller.handleResend(request(body), MSG_ID, stale, sign(body, MSG_ID, stale)),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects missing signature headers with 401', async () => {
    const { controller } = build();
    await expect(controller.handleResend(request(bounceEvent()))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects an empty body with 400', async () => {
    const { controller } = build();
    await expect(
      controller.handleResend({ rawBody: undefined } as RawBodyRequest<Request>),
    ).rejects.toThrow(BadRequestException);
  });

  it('records a bounce, keyed by lowercased address', async () => {
    const { controller, store } = build();
    const body = bounceEvent('Jane@Acme.com');
    const ts = nowSeconds();

    const res = await controller.handleResend(request(body), MSG_ID, ts, sign(body, MSG_ID, ts));

    expect(res).toEqual({ received: true });
    expect(await store.get('jane@acme.com')).toEqual({
      email: 'jane@acme.com',
      reason: 'mailbox does not exist',
      eventType: 'email.bounced',
      at: '2026-07-20T12:00:00.000Z',
    });
  });

  it('records complaints and suppression-list events too, one doc per address', async () => {
    const { controller, store } = build();
    for (const [type, email] of [
      ['email.complained', 'ann@acme.com'],
      ['email.suppressed', 'bob@acme.com'],
    ] as const) {
      const body = JSON.stringify({
        type,
        created_at: '2026-07-21T00:00:00.000Z',
        data: { to: [email] },
      });
      const ts = nowSeconds();
      await controller.handleResend(request(body), MSG_ID, ts, sign(body, MSG_ID, ts));
      expect(await store.get(email)).toMatchObject({ email, eventType: type });
    }
  });

  it('accepts data.email as the address carrier (suppression-list payload shape)', async () => {
    const { controller, store } = build();
    const body = JSON.stringify({ type: 'email.suppressed', data: { email: 'Sue@Acme.com' } });
    const ts = nowSeconds();

    await controller.handleResend(request(body), MSG_ID, ts, sign(body, MSG_ID, ts));

    expect(await store.get('sue@acme.com')).toMatchObject({
      email: 'sue@acme.com',
      eventType: 'email.suppressed',
      reason: 'address is on the provider suppression list',
    });
  });

  it('acknowledges event types it does not care about with 200 and stores nothing', async () => {
    const { controller, store } = build();
    const body = JSON.stringify({ type: 'email.delivered', data: { to: ['ok@acme.com'] } });
    const ts = nowSeconds();

    const res = await controller.handleResend(request(body), MSG_ID, ts, sign(body, MSG_ID, ts));

    expect(res).toEqual({ received: true });
    expect(await store.get('ok@acme.com')).toBeNull();
  });

  it('rejects a verified-but-malformed JSON body with 400', async () => {
    const { controller } = build();
    const body = 'not json at all';
    const ts = nowSeconds();
    await expect(
      controller.handleResend(request(body), MSG_ID, ts, sign(body, MSG_ID, ts)),
    ).rejects.toThrow(BadRequestException);
  });
});
