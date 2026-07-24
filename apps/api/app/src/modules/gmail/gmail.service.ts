import { Injectable, Logger } from '@nestjs/common';
import { GoogleOAuthService } from './google-oauth.service.js';
import type {
  EmailAddress,
  GmailAttachmentData,
  GmailAttachmentMeta,
  GmailMessageFull,
  GmailMessageSummary,
} from './gmail.types.js';

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1';

// Headers fetched in list (metadata) mode — keep in sync with the summary fields.
const METADATA_HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date', 'Importance', 'X-Priority'];

interface GmailHeader {
  name: string;
  value: string;
}

/** A node in the MIME tree (also carries headers/labels in metadata mode). */
interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
}

interface GmailMessageResponse {
  id: string;
  threadId: string;
  snippet?: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailPart;
}

@Injectable()
export class GmailService {
  private readonly logger = new Logger(GmailService.name);

  constructor(private readonly oauth: GoogleOAuthService) {}

  private async call<T>(userId: string, email: string, path: string, retry = true): Promise<T> {
    const accessToken = await this.oauth.getValidAccessToken(userId, email);
    const res = await fetch(`${GMAIL_API}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401 && retry) {
      // Token might have just expired between read and call — force refresh and retry once.
      await this.oauth.refreshAccessToken(userId, email);
      return this.call<T>(userId, email, path, false);
    }
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Gmail ${res.status}: ${body.slice(0, 200) || res.statusText}`);
    }
    return res.json() as Promise<T>;
  }

  async listRecentMessages(
    userId: string,
    email: string,
    count = 10,
  ): Promise<GmailMessageSummary[]> {
    const list = await this.call<{
      messages?: { id: string; threadId: string }[];
    }>(userId, email, `/users/me/messages?maxResults=${count}&labelIds=INBOX`);
    return this.fetchSummaries(
      userId,
      email,
      (list.messages ?? []).map((m) => m.id),
    );
  }

  /**
   * Fetch metadata summaries for a set of message ids, in parallel.
   *
   * Individual fetches are best-effort: a message can be deleted or moved out of
   * the mailbox between the list snapshot that named it and this fetch, which
   * makes Gmail answer 404 ("Requested entity was not found"). We skip such a
   * vanished message rather than letting one 404 reject the whole batch.
   * Non-404 errors still propagate.
   */
  private async fetchSummaries(
    userId: string,
    email: string,
    ids: string[],
  ): Promise<GmailMessageSummary[]> {
    if (ids.length === 0) return [];
    const headerParams = METADATA_HEADERS.map((h) => `metadataHeaders=${h}`).join('&');
    const details = await Promise.all(
      ids.map(async (id) => {
        try {
          return await this.call<GmailMessageResponse>(
            userId,
            email,
            `/users/me/messages/${id}?format=metadata&${headerParams}`,
          );
        } catch (e) {
          if (e instanceof Error && /Gmail 404/.test(e.message)) {
            this.logger.warn(`Skipping Gmail message ${id} for ${email} — vanished (404).`);
            return null;
          }
          throw e;
        }
      }),
    );
    return details.filter((d): d is GmailMessageResponse => d !== null).map(toSummary);
  }

  /**
   * Fetch a single message with its decoded body. Uses Gmail's `format=full`
   * and walks the MIME tree, decoding text/plain and text/html parts and
   * collecting attachment metadata (the attachment bytes are not inlined).
   */
  async getMessage(userId: string, email: string, id: string): Promise<GmailMessageFull> {
    const d = await this.call<GmailMessageResponse>(
      userId,
      email,
      `/users/me/messages/${id}?format=full`,
    );
    const headers = d.payload?.headers;
    const collected = { text: '', html: '', attachments: [] as GmailAttachmentMeta[] };
    collectParts(d.payload, collected);

    return {
      ...toSummary(d),
      to: parseAddressList(headerValue(headers, 'To')),
      cc: parseAddressList(headerValue(headers, 'Cc')),
      bodyText: collected.text,
      bodyHtml: collected.html,
      attachments: collected.attachments,
      // Message-ID header — powers the Gmail web deep link (rfc822msgid search).
      rfc822MessageId: headerValue(headers, 'Message-ID'),
    };
  }

  /**
   * Download a single attachment's bytes. The `attachmentId` comes from a
   * message's `attachments[]` metadata (see {@link getMessage}); filename and
   * mimeType live there too. Returns standard base64.
   */
  async getAttachment(
    userId: string,
    email: string,
    messageId: string,
    attachmentId: string,
  ): Promise<GmailAttachmentData> {
    const d = await this.call<{ size?: number; data?: string }>(
      userId,
      email,
      `/users/me/messages/${messageId}/attachments/${attachmentId}`,
    );
    return {
      attachmentId,
      size: d.size ?? 0,
      dataBase64: d.data ? Buffer.from(d.data, 'base64url').toString('base64') : '',
    };
  }
}

/** Build the shared summary fields (incl. priority signals) from a message. */
function toSummary(d: GmailMessageResponse): GmailMessageSummary {
  const headers = d.payload?.headers;
  const labels = d.labelIds ?? [];
  return {
    id: d.id,
    threadId: d.threadId,
    from: parseAddress(headerValue(headers, 'From')),
    to: parseAddressList(headerValue(headers, 'To')),
    cc: parseAddressList(headerValue(headers, 'Cc')),
    subject: headerValue(headers, 'Subject') || '(no subject)',
    snippet: d.snippet || '',
    date: d.internalDate
      ? new Date(parseInt(d.internalDate, 10)).toISOString()
      : new Date().toISOString(),
    unread: labels.includes('UNREAD'),
    important: labels.includes('IMPORTANT'),
    starred: labels.includes('STARRED'),
    labels,
    importanceHeader: headerValueOrNull(headers, 'Importance'),
    priorityHeader: headerValueOrNull(headers, 'X-Priority'),
  };
}

interface CollectAcc {
  text: string;
  html: string;
  attachments: GmailAttachmentMeta[];
}

/** Depth-first walk of the MIME tree, accumulating bodies and attachments. */
function collectParts(part: GmailPart | undefined, acc: CollectAcc): void {
  if (!part) return;
  const mime = part.mimeType ?? '';
  const filename = part.filename ?? '';
  const data = part.body?.data;

  if (filename && part.body?.attachmentId) {
    acc.attachments.push({
      attachmentId: part.body.attachmentId,
      filename,
      mimeType: mime,
      size: part.body.size ?? 0,
    });
  } else if (data && !filename && mime === 'text/plain') {
    acc.text += decodeBody(data);
  } else if (data && !filename && mime === 'text/html') {
    acc.html += decodeBody(data);
  }

  for (const child of part.parts ?? []) collectParts(child, acc);
}

/** Gmail encodes part bodies as base64url. */
function decodeBody(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
}

function headerValue(headers: GmailHeader[] | undefined, name: string): string {
  if (!headers) return '';
  const h = headers.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h?.value ?? '';
}

function headerValueOrNull(headers: GmailHeader[] | undefined, name: string): string | null {
  return headerValue(headers, name) || null;
}

/** Parse a single address header like `Alice <alice@x.com>` into name + email. */
function parseAddress(raw: string): EmailAddress {
  const s = (raw ?? '').trim();
  if (!s) return { name: '', email: '' };
  const m = s.match(/^(.*?)<([^>]+)>\s*$/);
  if (m) {
    const name = m[1]
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .trim();
    return { name, email: m[2].trim() };
  }
  return { name: '', email: s };
}

/** Parse a To/Cc list, splitting on commas that aren't inside quoted names. */
function parseAddressList(raw: string): EmailAddress[] {
  if (!raw) return [];
  const parts: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (const ch of raw) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
    } else if (ch === ',' && !inQuotes) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts.map(parseAddress).filter((a) => a.email);
}
