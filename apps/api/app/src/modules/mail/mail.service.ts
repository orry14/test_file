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
/**
 * The shared shell every Ropeteam email sits in.
 *
 * Email is not the web: no backdrop-filter, no custom properties, and Outlook
 * still needs tables. So the app's monochrome light theme — white surface, ink
 * for accent, hairline borders — becomes a solid white card on a grey page,
 * achieved with the only tools that survive a mail client. Everything is
 * inline; the `bgcolor` attributes are the fallback for clients that strip CSS
 * entirely.
 *
 * `preheader` is the grey line a client shows next to the subject in the list.
 * Left unset it leaks whatever text comes first, which for a code email is the
 * code itself — visible in a notification on a lock screen.
 */
function emailShell(opts: {
  preheader: string;
  heading: string;
  body: string;
  footer?: string;
}): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">',
    '</head>',
    '<body style="margin:0;padding:0;background:#F7F7F7;">',
    `<div style="display:none;font-size:1px;color:#F7F7F7;max-height:0;overflow:hidden">${escapeHtml(opts.preheader)}</div>`,
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F7F7F7" style="background:#F7F7F7;">',
    '<tr><td align="center" style="padding:40px 16px;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:460px;">',
    // Wordmark
    '<tr><td style="padding:0 4px 22px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:17px;font-weight:600;letter-spacing:-0.02em;color:#171717;">',
    'ropeteam',
    '</td></tr>',
    // The card
    '<tr><td bgcolor="#FFFFFF" style="background:#FFFFFF;border:1px solid #E5E5E5;border-radius:16px;padding:32px 28px;">',
    '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">',
    `<div style="font-size:20px;font-weight:600;letter-spacing:-0.02em;color:#171717;margin:0 0 10px;">${opts.heading}</div>`,
    opts.body,
    '</div>',
    '</td></tr>',
    // Footer
    '<tr><td style="padding:20px 4px 0;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#8f8f8f;">',
    opts.footer ?? 'Scaffolding for your team — never surveillance.',
    '</td></tr>',
    '</table></td></tr></table></body></html>',
  ].join('');
}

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
    const code = escapeHtml(mail.otp);
    const htmlBody = emailShell({
      // Deliberately does NOT contain the code: a preheader shows up in
      // notifications, and a sign-in code on a lock screen defeats the point.
      preheader: 'Your one-time sign-in code is inside.',
      heading: 'Your sign-in code',
      body: [
        '<p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#575757;">',
        'Enter this to finish signing in.',
        '</p>',
        // Table-wrapped so Outlook honours the fill; letter-spaced and mono so a
        // 6-digit code is easy to read off a screen and hard to mistype.
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">',
        '<tr><td align="center" bgcolor="#F7F7F7" style="background:#F7F7F7;border:1px solid #E5E5E5;border-radius:12px;padding:20px 12px;">',
        `<span style="font-family:'SF Mono',SFMono-Regular,Menlo,Consolas,monospace;font-size:32px;font-weight:600;letter-spacing:10px;color:#171717;">${code}</span>`,
        '</td></tr></table>',
        `<p style="margin:22px 0 0;font-size:13px;line-height:1.6;color:#8f8f8f;">Expires in ${expiresMin} minutes and can be used once.</p>`,
        '<p style="margin:8px 0 0;font-size:13px;line-height:1.6;color:#8f8f8f;">',
        "If you didn't ask for it, ignore this email — nobody can sign in without the code.",
        '</p>',
      ].join(''),
    });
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
      'confirm your email with a one-time code before you join.\n\n' +
      "If you weren't expecting this, you can ignore this email — nothing happens until " +
      'you open the link.\n';
    const htmlBody = emailShell({
      preheader: `${inviter} invited you to ${org}.`,
      heading: `Join ${org} on Ropeteam`,
      body: [
        `<p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#575757;"><span style="color:#171717">${inviter}</span> has invited you to join <span style="color:#171717">${org}</span>.</p>`,
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#171717" style="background:#171717;border-radius:10px;">',
        `<a href="${url}" style="display:inline-block;padding:12px 22px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">Accept the invitation</a>`,
        '</td></tr></table>',
        `<p style="margin:22px 0 0;font-size:13px;line-height:1.6;color:#8f8f8f;">Or paste this into your browser:<br><span style="word-break:break-all;color:#171717;text-decoration:underline">${url}</span></p>`,
        `<p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#8f8f8f;">Works once, expires in ${days} ${plural}. You'll confirm your email with a one-time code before you join.</p>`,
        '<p style="margin:8px 0 0;font-size:13px;line-height:1.6;color:#8f8f8f;">Not expecting this? Ignore it — nothing happens until you open the link.</p>',
      ].join(''),
    });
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
