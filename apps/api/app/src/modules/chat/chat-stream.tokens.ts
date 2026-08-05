/**
 * The desktop's stream credential.
 *
 * It authenticates by signing request BODIES with its device key, which a
 * socket handshake has none of — so it trades one signed POST for a
 * short-lived token. Accepted by the chat gateway and nowhere else:
 * JwtAuthGuard's type check is total and rejects any `typ` it does not know.
 */
export const STREAM_TICKET_TTL_SECONDS = 60;
export const STREAM_TOKEN_TYPE = 'stm';
