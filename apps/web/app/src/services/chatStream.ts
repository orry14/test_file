import { config } from '../config';
import { loadStoredToken } from './authStorage';

/**
 * The live chat stream.
 *
 * A fetch-based reader rather than `new EventSource(...)`: EventSource cannot
 * send an Authorization header, so the only way to authenticate it is a token
 * in the query string — and that lands verbatim in the server's request log.
 * fetch can send the header, so the credential never appears in a URL.
 *
 * THE STREAM IS AN ACCELERATOR, NOT A SOURCE OF TRUTH. The REST read with its
 * composite cursor stays canonical, and callers re-read on `open` — so a frame
 * lost to a deploy, a proxy, or a sleeping laptop is invisible rather than a
 * missing message. That is what lets this reconnect bluntly and carry no
 * replay logic at all.
 */

export interface ChatStreamHandlers {
  /** Fired on (re)connect — the caller should gap-fill from REST. */
  onOpen?: () => void;
  onMessage?: (threadKey: string, message: unknown) => void;
  onTyping?: (threadKey: string, userId: string) => void;
  onPresence?: (online: string[]) => void;
}

/** Backoff between reconnects, jittered so a fleet does not resynchronise. */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

export function openChatStream(handlers: ChatStreamHandlers): () => void {
  let closed = false;
  let controller: AbortController | null = null;
  let attempt = 0;
  let timer: number | undefined;

  const run = async (): Promise<void> => {
    if (closed) return;
    controller = new AbortController();
    try {
      const token = loadStoredToken();
      if (!token) throw new Error('not signed in');
      const res = await fetch(`${config.apiBaseUrl}/api/chat/stream`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
        signal: controller.signal,
      });
      // A refused stream is not a transport hiccup — retrying it in a loop just
      // hammers the server with a credential it has already rejected.
      if (res.status === 401 || res.status === 403) return;
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);

      attempt = 0;
      handlers.onOpen?.();

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // Decode with stream:true — a multi-byte character can straddle two
        // chunks, and decoding each chunk alone corrupts it.
        buf += decoder.decode(value, { stream: true });
        let cut: number;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          dispatch(frame, handlers);
        }
      }
    } catch {
      /* fall through to the retry below */
    }
    if (closed) return;
    // Jittered so every client does not return in the same instant after a
    // deploy — a synchronised herd is what exhausts the connection pool.
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt++) * (0.5 + Math.random());
    timer = window.setTimeout(() => void run(), wait);
  };

  void run();

  return () => {
    closed = true;
    if (timer) window.clearTimeout(timer);
    controller?.abort();
  };
}

function dispatch(frame: string, handlers: ChatStreamHandlers): void {
  // `: comment` frames are keep-alives.
  if (!frame || frame.startsWith(':')) return;
  let event = 'message';
  let data = '';
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return;
  }
  if (event === 'message') {
    handlers.onMessage?.(parsed.threadKey as string, parsed.message);
  } else if (event === 'typing') {
    handlers.onTyping?.(parsed.threadKey as string, parsed.userId as string);
  } else if (event === 'presence') {
    handlers.onPresence?.((parsed.online as string[]) ?? []);
  }
}
