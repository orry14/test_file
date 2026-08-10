import { Injectable, Logger } from '@nestjs/common';
import { MailService } from '../mail/mail.service.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { previousDigestWindowFrom } from './digest-window.js';
import { ReportService } from './report.service.js';
import { TeamsService } from '../teams/teams.service.js';
import { runInOrg, runUnscoped } from '../../common/context/org-context.js';

/**
 * The weekly digest, delivered rather than fetched.
 *
 * Managers live in inboxes. A dashboard nobody opens is worth nothing, so the
 * one-pager the Overview page already produces goes out as an email on Monday
 * morning — covering the week that just closed. A Monday email about the
 * current week would describe a week a few hours old.
 *
 * Nothing here generates content: it reads the digest the devices (or the server
 * fallback) already produced. If no digest exists, no email goes out — an empty
 * "here is your week" is worse than silence.
 */

const HOUR_MS = 60 * 60 * 1000;
/** How often to look for orgs due a send. Hourly is enough for a weekly email. */
const TICK_MS = HOUR_MS;
/** Local hour to aim for. 8am is before most standups it is meant to replace. */
const SEND_HOUR = 8;
/** Monday — the first morning the closed week exists in full. */
const SEND_DAY = 1;

@Injectable()
export class DigestMailService {
  private readonly logger = new Logger(DigestMailService.name);
  private timer: NodeJS.Timeout | null = null;
  /** Last ISO week we sent for, per org — the idempotence guard. */
  private readonly sentFor = new Map<string, string>();

  constructor(
    private readonly mail: MailService,
    private readonly orgs: OrgsRepository,
    private readonly memberships: MembershipsRepository,
    private readonly repo: RopeteamRepository,
    private readonly reports: ReportService,
    private readonly teams: TeamsService,
  ) {
    // unref() so the timer never holds the process open — same as the KB resync.
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  isEnabled(): boolean {
    return (process.env.ROPETEAM_WEEKLY_DIGEST ?? '').trim() === 'true';
  }

  /**
   * Send this week's digest to every manager and admin of every org.
   *
   * Opt-in by env: an unexpected email to a whole company is far worse than a
   * missing one, so this stays off until somebody turns it on deliberately.
   */
  async tick(force = false): Promise<{ sent: number; skipped: number }> {
    if (!force && !this.isEnabled()) return { sent: 0, skipped: 0 };

    const now = new Date();
    if (!force && (now.getDay() !== SEND_DAY || now.getHours() !== SEND_HOUR)) {
      return { sent: 0, skipped: 0 };
    }

    const week = isoWeekKey(now);
    let sent = 0;
    let skipped = 0;

    // Listing orgs is genuinely cross-tenant — it is the loop that then enters
    // each tenant's own scope.
    const orgs = await runUnscoped('weekly digest: enumerate orgs to send for', () =>
      this.orgs.listAll(),
    );

    for (const org of orgs) {
      if (!force && this.sentFor.get(org.id) === week) {
        skipped += 1;
        continue;
      }
      try {
        const count = await runInOrg({ orgId: org.id, userId: 'system', role: 'owner' }, () =>
          this.sendForOrg(org.id, org.name),
        );
        if (count > 0) {
          this.sentFor.set(org.id, week);
          sent += count;
        } else {
          skipped += 1;
        }
      } catch (err) {
        // One org failing must not stop the rest.
        this.logger.warn(
          `Weekly digest failed for org ${org.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (sent > 0) this.logger.log(`Weekly digest: ${sent} sent, ${skipped} orgs skipped`);
    return { sent, skipped };
  }

  /** Returns how many recipients were mailed for this org. */
  private async sendForOrg(orgId: string, orgName: string): Promise<number> {
    // The bucket the closed week lives in — see digest-window.ts. This used to
    // read the CURRENT week, which on a Monday morning is hours old: the email
    // either found nothing to send or recapped an empty week.
    const org = await this.orgs.findById(orgId);
    const from = previousDigestWindowFrom(org?.timezone);
    const digest = await this.repo.getDigest(from);
    // No digest means no devices produced one and no key is set to fall back on.
    // Sending "here is your week" with nothing in it would be worse than silence.
    if (!digest || (!digest.headline && digest.items.length === 0)) return 0;

    const recipients = await this.managersOf(orgId);
    if (recipients.length === 0) return 0;

    let count = 0;
    for (const r of recipients) {
      const onePager = await this.reports.getOnePager(
        r.userId,
        { from, label: 'Last Week' },
        r.role,
        'previous',
      );
      if (!onePager?.markdown) continue;
      await this.mail.sendEmail({
        to: r.email,
        subject: `${orgName} — last week`,
        textBody: onePager.markdown,
        htmlBody: markdownToHtml(onePager.markdown, this.appUrl()),
      });
      count += 1;
    }
    return count;
  }

  /**
   * Who gets it: org staff, plus anyone who manages a team. Each recipient's
   * one-pager is generated against their OWN scope, so a team manager sees their
   * team and an admin sees the org — the email cannot leak past what its reader
   * could already see on the page.
   */
  private async managersOf(
    orgId: string,
  ): Promise<{ userId: string; email: string; role: 'owner' | 'admin' | 'member' }[]> {
    const members = await this.memberships.listForOrg(orgId, 'active');
    const out: { userId: string; email: string; role: 'owner' | 'admin' | 'member' }[] = [];
    for (const m of members) {
      if (!m.email) continue;
      const isStaff = m.role === 'owner' || m.role === 'admin';
      if (isStaff || (await this.teams.isManagerAnywhere(m.userId))) {
        out.push({ userId: m.userId, email: m.email, role: m.role });
      }
    }
    return out;
  }

  /** Where the email's button points. Env-overridable for staging. */
  private appUrl(): string {
    const raw = (process.env.APP_BASE_URL ?? '').trim();
    return raw.replace(/\/+$/, '') || 'https://app.ropeteam.ai';
  }
}

/** Year + ISO week, so "already sent this week" survives a restart mid-Monday. */
function isoWeekKey(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${week}`;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Render the one-pager's markdown as email HTML. Deliberately hand-rolled and
 * tiny: this handles exactly the constructs buildOnePager emits (h1, h2, bullets,
 * bold, blank lines, a trailing italic note) and escapes everything first, so
 * member names and project names can never inject markup.
 */
export function markdownToHtml(md: string, appUrl: string): string {
  const lines = md.split('\n');
  const body: string[] = [];
  let inList = false;
  const closeList = (): void => {
    if (inList) {
      body.push('</ul>');
      inList = false;
    }
  };
  const inline = (s: string): string =>
    escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong style="color:#171717">$1</strong>')
      .replace(/_(.+?)_/g, '<em>$1</em>');

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.startsWith('# ')) {
      closeList();
      body.push(
        `<h1 style="margin:0 0 6px;font-size:22px;font-weight:600;letter-spacing:-0.02em;color:#171717">${inline(line.slice(2))}</h1>`,
      );
    } else if (line.startsWith('## ')) {
      closeList();
      body.push(
        `<h2 style="margin:26px 0 8px;font-size:12px;font-weight:600;letter-spacing:0.1em;text-transform:uppercase;color:#8f8f8f">${inline(line.slice(3))}</h2>`,
      );
    } else if (line.startsWith('- ')) {
      if (!inList) {
        body.push('<ul style="margin:0;padding-left:18px;color:#575757">');
        inList = true;
      }
      body.push(`<li style="margin:0 0 6px;line-height:1.6">${inline(line.slice(2))}</li>`);
    } else if (line === '') {
      closeList();
    } else {
      closeList();
      body.push(`<p style="margin:0 0 12px;line-height:1.65;color:#575757">${inline(line)}</p>`);
    }
  }
  closeList();

  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">',
    '</head><body style="margin:0;padding:0;background:#ffffff">',
    '<div style="max-width:640px;margin:0 auto;padding:32px 24px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif">',
    body.join('\n'),
    `<p style="margin:32px 0 0"><a href="${escapeHtml(appUrl)}/overview" style="display:inline-block;background:#171717;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:9px">Open the team story</a></p>`,
    '<p style="margin:24px 0 0;font-size:11px;color:#8f8f8f">You are getting this because you manage a team in Ropeteam. Scores describe the work, never the people.</p>',
    '</div></body></html>',
  ].join('\n');
}
