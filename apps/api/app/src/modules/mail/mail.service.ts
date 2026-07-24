import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { ResendClient } from './resend.provider.js';

export interface OtpMail {
  to: string;
  otp: string;
  expiresInSeconds: number;
}

/**
 * An invitation to join an org.
 *
 * `acceptUrl` carries the ONLY copy of the raw invite token that will ever
 * exist: the database holds sha256(token) and nothing else, so this email is
 * the whole credential. Treat it accordingly — it is never echoed back to the
 * inviter, and the invites service never logs it.
 */
export interface InviteMail {
  to: string;
  /** The org's display name, as the invitee will see it. Untrusted input. */
  orgName: string;
  /** Who sent the invitation — display name, else their email. Untrusted input. */
  inviterName: string;
  /** `${frontendOrigin}/invite/${token}` — the single-use acceptance link. */
  acceptUrl: string;
  expiresInDays: number;
}

/**
 * Generic transactional email payload. Used by callers that need to send
 * something other than an OTP (e.g. the weekly digest scheduled job).
 * Always carry both `textBody` and `htmlBody` so clients without HTML
 * rendering (text-only mail clients, accessibility tools, plain piping
 * into terminals) still get the content.
 */
export interface EmailMessage {
  to: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}

/**
 * Minimal HTML entity escaping for values that came from a user (org names,
 * display names, URLs built from them).
 *
 * `&` must be replaced first or it would re-escape the ampersands the later
 * replacements introduce. Quotes are included because these values land inside
 * attributes (`href="…"`) as well as in text nodes.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Sends transactional mail.
 *
 * Three providers today:
 *   - `console` — logs the OTP to stdout. Dev only. Zero infra dependencies;
 *                 lets the auth flow round-trip without a real mail account.
 *   - `ses`     — AWS SES (SESv2 SendEmail). Requires AWS_ACCESS_KEY_ID +
 *                 AWS_SECRET_ACCESS_KEY in `.env` and a verified
 *                 `mail.fromAddress` in the AWS SES console.
 *   - `resend`  — Resend REST API. Requires RESEND_API_KEY and a domain
 *                 verified at https://resend.com/domains. This is the hosted
 *                 default for ropeteam.ai: DNS-only setup, no AWS account and
 *                 no sandbox-exit ticket to send to arbitrary recipients.
 *
 * SES gotcha: new accounts live in the "sandbox" until AWS lifts the limit,
 * which means you can only send to **verified** recipient addresses. Verify
 * test recipients at https://console.aws.amazon.com/ses/home → Identities
 * → Create identity → Email address. Production accounts need to request
 * production access ("Move out of sandbox") to send to arbitrary recipients.
 *
 * Resend has the same shape of trap in a smaller form: until the sending
 * domain is verified you may only send to the account owner's own address.
 * The API says so plainly in the error body, which is why the transport
 * propagates it verbatim into our logs.
 */
@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private sesClient: SESv2Client | null = null;
  private resendClient: ResendClient | null = null;

  constructor(private readonly cfg: AppConfigService) {}

  async sendOtp(mail: OtpMail): Promise<void> {
    switch (this.cfg.mail.provider) {
      case 'console':
        this.logger.warn(
          `[DEV MAIL] OTP for ${mail.to}: ${mail.otp} (expires in ${mail.expiresInSeconds}s)`,
        );
        return;
      case 'ses':
        return this.sendEmailViaSes(this.renderOtpMessage(mail));
      case 'resend':
        return this.sendEmailViaResend(this.renderOtpMessage(mail));
      default:
        throw new Error(`Unknown mail provider "${this.cfg.mail.provider}"`);
    }
  }

  /**
   * Send an org invitation. Same three-transport routing as {@link sendOtp},
   * and for the same reason: the message is rendered once, above the switch, so
   * the copy a person receives is a property of the product rather than of the
   * transport.
   *
   * The `console` branch prints the acceptance link because `console` IS the dev
   * inbox — it is the only way to round-trip an invite without a mail account,
   * exactly as it is the only way to round-trip an OTP. It cannot leak a real
   * user's token, because config.schema.ts refuses to boot production with
   * `mail.provider = "console"`.
   */
  async sendInvite(mail: InviteMail): Promise<void> {
    switch (this.cfg.mail.provider) {
      case 'console':
        this.logger.warn(
          `[DEV MAIL] ${mail.inviterName} invited ${mail.to} to ${mail.orgName}: ` +
            `${mail.acceptUrl} (expires in ${mail.expiresInDays} days)`,
        );
        return;
      case 'ses':
        return this.sendEmailViaSes(this.renderInviteMessage(mail));
      case 'resend':
        return this.sendEmailViaResend(this.renderInviteMessage(mail));
      default:
        throw new Error(`Unknown mail provider "${this.cfg.mail.provider}"`);
    }
  }

  /**
   * Send an arbitrary email — caller supplies subject + bodies. Same provider
   * routing as `sendOtp`. Used by scheduled jobs (weekly digest) and any
   * future non-OTP notifications.
   *
   * Failures are logged with the provider's own error name/status and re-thrown
   * so the caller can choose to swallow (best-effort) or surface (user-triggered).
   */
  async sendEmail(msg: EmailMessage): Promise<void> {
    switch (this.cfg.mail.provider) {
      case 'console':
        this.logger.warn(
          `[DEV MAIL] To ${msg.to}\n  Subject: ${msg.subject}\n  ${msg.textBody.split('\n').join('\n  ')}`,
        );
        return;
      case 'ses':
        return this.sendEmailViaSes(msg);
      case 'resend':
        return this.sendEmailViaResend(msg);
      default:
        throw new Error(`Unknown mail provider "${this.cfg.mail.provider}"`);
    }
  }

  /**
   * The one place the sign-in email is written.
   *
   * It used to live inside the SES path, which meant switching provider
   * silently changed the message a user received. Rendering here — above the
   * provider switch — makes "what the email says" a property of the product,
   * not of the transport we happen to be paying for this quarter.
   */
  private renderOtpMessage(mail: OtpMail): EmailMessage {
    const expiresMin = Math.round(mail.expiresInSeconds / 60);
    const subject = 'Your Ropeteam sign-in code';
    const textBody =
      `Your Ropeteam sign-in code is: ${mail.otp}\n\n` +
      `It expires in ${expiresMin} minutes. If you didn't request this, you can ignore this email.\n`;
    const htmlBody =
      '<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111">' +
      '<p>Your Ropeteam sign-in code is:</p>' +
      `<p style="font-size:28px;font-weight:600;letter-spacing:4px;margin:16px 0">${mail.otp}</p>` +
      `<p style="color:#666;font-size:14px">It expires in ${expiresMin} minutes. If you didn't request this, you can ignore this email.</p>` +
      '</body></html>';
    return { to: mail.to, subject, textBody, htmlBody };
  }

  /**
   * The one place the invitation email is written — the counterpart to
   * {@link renderOtpMessage}, above the provider switch for the same reason.
   *
   * `orgName` and `inviterName` are attacker-influenced (anyone who can create
   * an org picks its name), so they are escaped before they reach the HTML body.
   * The OTP renderer needs no such care because a six-digit code is the only
   * thing it interpolates; a display name is free-form text, and free-form text
   * spliced into markup is how an invite email becomes a phishing page in the
   * recipient's own inbox.
   */
  private renderInviteMessage(mail: InviteMail): EmailMessage {
    const org = escapeHtml(mail.orgName);
    const inviter = escapeHtml(mail.inviterName);
    const url = escapeHtml(mail.acceptUrl);
    const days = mail.expiresInDays;
    const plural = days === 1 ? 'day' : 'days';

    const subject = `${mail.inviterName} invited you to ${mail.orgName} on Ropeteam`;
    const textBody =
      `${mail.inviterName} has invited you to join ${mail.orgName} on Ropeteam.\n\n` +
      `Accept the invitation:\n${mail.acceptUrl}\n\n` +
      `This link works once and expires in ${days} ${plural}. You'll be asked to ` +
      "confirm your email with a one-time code before you join.\n\n" +
      "If you weren't expecting this, you can ignore this email — nothing happens until " +
      'you open the link.\n';
    const htmlBody =
      '<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111">' +
      `<p><strong>${inviter}</strong> has invited you to join <strong>${org}</strong> on Ropeteam.</p>` +
      `<p style="margin:24px 0"><a href="${url}" style="background:#111;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:600">Accept the invitation</a></p>` +
      `<p style="color:#666;font-size:14px">Or paste this link into your browser:<br><span style="word-break:break-all">${url}</span></p>` +
      `<p style="color:#666;font-size:14px">This link works once and expires in ${days} ${plural}. ` +
      "You'll be asked to confirm your email with a one-time code before you join.</p>" +
      '<p style="color:#666;font-size:14px">If you weren\'t expecting this, you can ignore this ' +
      'email — nothing happens until you open the link.</p>' +
      '</body></html>';
    return { to: mail.to, subject, textBody, htmlBody };
  }

  /**
   * The `From:` header, shared by every real provider so a switch of transport
   * can't change how the sender appears in a user's inbox.
   */
  private fromHeader(): string {
    const { fromAddress, fromName } = this.cfg.mail;
    return fromName ? `${fromName} <${fromAddress}>` : fromAddress;
  }

  private async sendEmailViaSes(msg: EmailMessage): Promise<void> {
    const client = this.ses();

    try {
      await client.send(
        new SendEmailCommand({
          FromEmailAddress: this.fromHeader(),
          Destination: { ToAddresses: [msg.to] },
          Content: {
            Simple: {
              Subject: { Data: msg.subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: msg.textBody, Charset: 'UTF-8' },
                Html: { Data: msg.htmlBody, Charset: 'UTF-8' },
              },
            },
          },
        }),
      );
      this.logger.log(`Email queued via SES → ${msg.to} (subject: ${msg.subject})`);
    } catch (err) {
      // Surface the AWS error name (e.g., `MessageRejected`, `NotAuthorizedException`)
      // — these are well-known and let ops triage from logs without a stack trace.
      const name = (err as { name?: string }).name ?? 'unknown';
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`SES send failed (${name}) for ${msg.to}: ${message}`);
      throw err;
    }
  }

  private async sendEmailViaResend(msg: EmailMessage): Promise<void> {
    const client = this.resend();

    try {
      const { id } = await client.send({
        from: this.fromHeader(),
        to: msg.to,
        subject: msg.subject,
        text: msg.textBody,
        html: msg.htmlBody,
      });
      // Log the Resend message id: it is the only handle that ties this line to
      // a row in the Resend dashboard, where bounces and opens are recorded.
      this.logger.log(`Email queued via Resend → ${msg.to} (id: ${id}, subject: ${msg.subject})`);
    } catch (err) {
      // The transport has already folded the HTTP status and Resend's own error
      // JSON into the message, so one line is enough for triage.
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Resend send failed for ${msg.to}: ${message}`);
      throw err;
    }
  }

  /**
   * Lazy SES client. Credentials come from `mail.ses.{key,secret}` in coder.json
   * (or the hosted env's config blob). If those are blank we fall back to the
   * standard `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` env vars (handy in
   * K8s where the same Secret can supply them as native env vars too).
   */
  private ses(): SESv2Client {
    if (this.sesClient) return this.sesClient;
    const { region, key, secret } = this.cfg.mail.ses;
    const accessKeyId = key || process.env.AWS_ACCESS_KEY_ID || '';
    const secretAccessKey = secret || process.env.AWS_SECRET_ACCESS_KEY || '';
    if (!accessKeyId || !secretAccessKey) {
      throw new Error(
        'AWS SES credentials missing — set mail.ses.key + mail.ses.secret in coder.json ' +
          '(or AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY in env) when mail.provider = "ses"',
      );
    }
    this.sesClient = new SESv2Client({
      region,
      credentials: { accessKeyId, secretAccessKey },
    });
    this.logger.log(`SES client initialised (region=${region})`);
    return this.sesClient;
  }

  /**
   * Lazy Resend client, mirroring {@link ses}: constructed on first send rather
   * than at boot, so a misconfigured mail section can never stop the API from
   * starting and serving health checks.
   *
   * The key normally arrives as `mail.resend.apiKey` (from `RESEND_API_KEY`),
   * but we also read the raw env var here: when the whole config is supplied as
   * an `APP_CONFIG_JSON` blob the per-var overlay is skipped, and Railway users
   * still expect a plain `RESEND_API_KEY` variable to work.
   */
  private resend(): ResendClient {
    if (this.resendClient) return this.resendClient;
    const apiKey = this.cfg.mail.resend.apiKey || process.env.RESEND_API_KEY || '';
    if (!apiKey) {
      throw new Error(
        'Resend API key missing — set mail.resend.apiKey (or RESEND_API_KEY in env) ' +
          'when mail.provider = "resend"',
      );
    }
    this.resendClient = new ResendClient(apiKey);
    this.logger.log('Resend client initialised');
    return this.resendClient;
  }

  onModuleDestroy(): void {
    this.sesClient?.destroy();
    this.sesClient = null;
    // Nothing to tear down for Resend — `fetch` owns its own agent and each
    // send is a self-contained request. Dropping the reference just keeps the
    // lazy-init contract honest if the module is ever re-created in tests.
    this.resendClient = null;
  }
}
