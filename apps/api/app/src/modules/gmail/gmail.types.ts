/** A parsed email address: display name (may be "") + the address itself. */
export interface EmailAddress {
  name: string;
  email: string;
}

/** Summary of a single Gmail message, as returned to API clients. */
export interface GmailMessageSummary {
  id: string;
  threadId: string;
  from: EmailAddress; // parsed; {name:"", email:""} if the header was absent
  /** Parsed To recipients. Omitted by callers that don't need them. */
  to?: EmailAddress[];
  /** Parsed Cc recipients — see `to`. */
  cc?: EmailAddress[];
  subject: string;
  snippet: string;
  date: string; // ISO
  unread: boolean;
  // ---- priority / triage signals ----
  /** Gmail's IMPORTANT label is set. */
  important: boolean;
  /** Gmail's STARRED label is set. */
  starred: boolean;
  /** All raw Gmail label ids (INBOX, UNREAD, CATEGORY_*, etc.) for categorization. */
  labels: string[];
  /** SMTP `Importance` header value (e.g. "high"), or null. */
  importanceHeader: string | null;
  /** SMTP `X-Priority` header value (e.g. "1"), or null. */
  priorityHeader: string | null;
}

/** One connected account's slice of the aggregated inbox response. */
export interface AccountMessages {
  email: string;
  messages: GmailMessageSummary[];
  /** null = ok; "reauth_required" when the token is dead; otherwise an error string. */
  error: string | null;
}

/** Metadata for a single attachment on a message (the bytes are not inlined). */
export interface GmailAttachmentMeta {
  /** Pass to Gmail's attachments.get to download the bytes. */
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
}

/**
 * Full single-message view, including decoded body text. Extends the summary
 * with recipients, decoded bodies, and attachment metadata.
 */
export interface GmailMessageFull extends GmailMessageSummary {
  to: EmailAddress[];
  cc: EmailAddress[];
  /** Decoded text/plain part, "" if none. */
  bodyText: string;
  /** Decoded text/html part, "" if none. */
  bodyHtml: string;
  attachments: GmailAttachmentMeta[];
  /**
   * The email's `Message-ID` header (e.g. `<CAF…@mail.gmail.com>`). Used to build
   * a Gmail web deep link via `#search/rfc822msgid:…` — the only reliable way to
   * open a specific message, since Gmail's web URL doesn't accept the API id. "" if absent.
   */
  rfc822MessageId: string;
}

/** A downloaded attachment's bytes (base64) plus its size. */
export interface GmailAttachmentData {
  attachmentId: string;
  size: number;
  /** Standard base64 (decoded from Gmail's base64url). */
  dataBase64: string;
}

/**
 * A Google account a user has connected for Gmail access. The refresh token is
 * stored encrypted (`refreshTokenEnc`); the access token is short-lived and
 * refreshed on demand.
 */
export interface ConnectedAccount {
  /** Gmail address — globally unique, the natural key for an account. */
  email: string;
  /** Id of the user that owns this connection. */
  userId: string;
  /** Encrypted refresh token (never store the plaintext). */
  refreshTokenEnc: string;
  /** Last-minted access token. */
  accessToken: string;
  /** Epoch millis at which `accessToken` should be treated as expired. */
  accessTokenExpiresAt: number;
  /** Space-delimited scopes Google granted. */
  scope: string;
}

/** Google's response to an authorization-code or refresh-token grant. */
export interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope: string;
  token_type: string;
  id_token?: string;
}
