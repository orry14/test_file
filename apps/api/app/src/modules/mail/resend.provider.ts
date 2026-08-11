/**
 * Resend transport — a hand-rolled REST client instead of the `resend` npm SDK.
 *
 * Why no SDK: the whole surface we need is a single POST with a bearer token,
 * and Node 20 ships `fetch` in core. Pulling a dependency (plus its transitive
 * tree) into a deployment that already carries the AWS SES client buys us
 * nothing but supply-chain risk and cold-start weight on Railway.
 *
 * This file is deliberately a *transport*, not a mail abstraction: it knows the
 * wire format and nothing about OTPs, branding, or which provider is active.
 * Retries, logging and message rendering all belong to MailService, so that the
 * console/SES/Resend paths stay behaviourally identical above this line.
 */

/** Resend's transactional send endpoint. Versioning is via the key, not the path. */
const RESEND_SEND_URL = 'https://api.resend.com/emails';

/**
 * Hard ceiling on a single send. Mail is dispatched inline on the auth request
 * path (POST /api/auth/signup awaits it), so an unresponsive Resend edge must
 * not be able to pin a request — and behind it a Node worker — indefinitely.
 * `fetch` has no default timeout, hence the explicit AbortController below.
 * Ten seconds is far above Resend's normal ~200ms and far below any sane
 * client/proxy timeout, so a hang surfaces as our error, not a gateway 504.
 */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * One outbound message. `from` is a fully-formed header value — either a bare
 * address or `Display Name <addr@domain>` — because Resend parses the same RFC
 * 5322 form SES does, and MailService already builds that string once for both.
 *
 * Both bodies are required: Resend accepts either alone, but sending only HTML
 * makes the message look like bulk mail to spam filters and leaves text-only
 * clients with nothing to render.
 */
export interface ResendMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Resend's success payload: the message id, useful for correlating with their dashboard. */
export interface ResendSendResult {
  id: string;
}

export class ResendClient {
  constructor(private readonly apiKey: string) {}

  /**
   * POST the message and resolve with Resend's message id.
   *
   * Throws (never returns a status) on any non-2xx, carrying both the HTTP
   * status and the raw response body. Resend's error bodies are specific and
   * actionable — "The domain is not verified", "Invalid `to` field",
   * "You can only send testing emails to your own address" — and those are
   * exactly the strings an operator needs in the logs when sign-in mail stops
   * arriving. Losing them to a generic "send failed" costs an hour of triage.
   */
  async send(msg: ResendMessage): Promise<ResendSendResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let res: Response;
    try {
      res = await fetch(RESEND_SEND_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        // `to` is an array even for a single recipient — Resend accepts a bare
        // string too, but the array form is the documented shape and keeps the
        // door open for cc/bcc without reshaping the payload.
        body: JSON.stringify({
          from: msg.from,
          to: [msg.to],
          subject: msg.subject,
          text: msg.text,
          html: msg.html,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      // An abort surfaces as a bare `AbortError` with no context; rewrite it so
      // the log line says *why* the call died rather than just "This operation
      // was aborted". Everything else (DNS, TLS, socket) propagates untouched.
      if ((err as { name?: string }).name === 'AbortError') {
        throw new Error(`Resend request timed out after ${REQUEST_TIMEOUT_MS}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      // Read the body defensively: a proxy-generated 502 may have no readable
      // body at all, and failing *while reporting a failure* would mask the
      // status code, which is the one thing we always have.
      const body = await res.text().catch(() => '');
      throw new Error(`Resend send failed (${res.status}): ${body}`);
    }

    // The id is a convenience, not a contract we depend on — tolerate a body
    // we can't parse rather than turning a delivered email into an exception.
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return { id: data.id ?? '' };
  }
}
