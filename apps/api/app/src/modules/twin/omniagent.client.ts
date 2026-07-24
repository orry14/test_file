import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';

/**
 * Thin HTTP client for the Napster Omniagent platform (Companion API).
 * Documented surface: base https://companion-api.napster.com, prefix /public,
 * auth via `X-Api-Key` (server-side ONLY — the key never reaches the browser;
 * the UI gets short-lived connection payloads minted here).
 *
 * Resources used: agents (the twin's brain/persona), connections (WebRTC/WS
 * for voice-video calls and realtime chat), sessions (transcripts).
 */

export interface OmniagentAgent {
  id: string;
  name?: string;
  /** The companion behind the agent — carries the avatar. */
  companionId?: string;
  previewUrl?: string;
  [key: string]: unknown;
}

export interface OmniagentCompanion {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  /** Avatar still image. Its presence is what makes a twin video-callable. */
  previewUrl?: string | null;
  videoLoopUrl?: string | null;
  [key: string]: unknown;
}

export interface OmniagentConnection {
  /** Everything the Web SDK needs to mount the call — passed through as-is. */
  [key: string]: unknown;
}

@Injectable()
export class OmniagentClient {
  private readonly logger = new Logger(OmniagentClient.name);

  constructor(private readonly cfg: AppConfigService) {}

  isConfigured(): boolean {
    return this.cfg.isTwinPlatformConfigured();
  }

  private assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(
        'Twin platform is not configured — set twinPlatform.baseUrl in coder.json ' +
          'and TWIN_PLATFORM_API_KEY in the environment.',
      );
    }
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    this.assertConfigured();
    const base = this.cfg.twinPlatform.baseUrl.replace(/\/$/, '');
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': process.env.TWIN_PLATFORM_API_KEY as string,
        ...(init.headers ?? {}),
      },
    });
    const raw = await res.text().catch(() => '');
    if (!res.ok) {
      // Surface the platform's own error message — a bare status can't tell
      // "expired key" apart from "wrong org scope" or a schema mismatch.
      const detail = raw.slice(0, 400);
      this.logger.warn(`Omniagent ${init.method ?? 'GET'} ${path} → ${res.status}: ${detail}`);
      throw new ServiceUnavailableException(
        `Twin platform request failed (${res.status}) — ${path}${detail ? `: ${detail}` : ''}`,
      );
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }

  /** Agents already provisioned in the org (dashboard-created twins included). */
  listAgents(): Promise<OmniagentAgent[]> {
    return this.call<OmniagentAgent[]>('/agents');
  }

  /** Companions in the org catalog — carry the avatar (`previewUrl`). */
  listCompanions(): Promise<OmniagentCompanion[]> {
    return this.call<OmniagentCompanion[]>('/companions');
  }

  getCompanion(companionId: string): Promise<OmniagentCompanion> {
    return this.call<OmniagentCompanion>(`/companions/${companionId}`);
  }

  /**
   * Create a digital twin from a hosted photo (+ optional voice clip) →
   * returns a companion (with the generated avatar). `externalClientId` ties
   * it to our user. Consent/KYC is enforced platform-side; a
   * `DigitalTwinConsentRequired` error surfaces when the org/person hasn't
   * granted it.
   */
  createDigitalTwin(input: {
    firstName: string;
    lastName: string;
    description: string;
    gender: string;
    ethnicity: string;
    externalClientId: string;
    pictureUrl?: string;
    voiceUrl?: string;
  }): Promise<OmniagentCompanion> {
    return this.call<OmniagentCompanion>('/digital-twins', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Create an agent bound to a companion (needs providerSettings — mirrors a dashboard agent). */
  createAgentForCompanion(companionId: string, name: string): Promise<OmniagentAgent> {
    return this.call<OmniagentAgent>('/agents', {
      method: 'POST',
      body: JSON.stringify({
        companionId,
        name,
        providerSettings: {
          turnDetection: { threshold: 0.9, prefix_padding_ms: 400, silence_duration_ms: 500 },
          temperature: 1.0,
        },
      }),
    });
  }

  /** Create the twin's agent — persona/instructions live platform-side. */
  createAgent(input: {
    name: string;
    instructions: string;
    voiceId?: string;
  }): Promise<OmniagentAgent> {
    return this.call<OmniagentAgent>('/agents', {
      method: 'POST',
      body: JSON.stringify({
        name: input.name,
        instructions: input.instructions,
        ...(input.voiceId ? { voiceId: input.voiceId } : {}),
      }),
    });
  }

  getAgent(agentId: string): Promise<OmniagentAgent> {
    return this.call<OmniagentAgent>(`/agents/${agentId}`);
  }

  /**
   * Mint a WebRTC call connection for a member (documented shape:
   * `{channelType, externalClientId}` → `{token, connection}`). The token
   * goes to the browser's NapsterCompanionApiSdk; `externalClientId` keys the
   * platform's persistent memory to OUR user id, so the twin remembers each
   * member across sessions.
   */
  createConnection(agentId: string, externalClientId: string): Promise<OmniagentConnection> {
    // Platform rule: alphanumeric, no specials, ≤32 chars. A UUID minus its
    // dashes is exactly 32 hex chars — still unique per user, still stable
    // across sessions (which is what keys the twin's per-member memory).
    const clientId = externalClientId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);
    return this.call<OmniagentConnection>(`/agents/${agentId}/connections`, {
      method: 'POST',
      body: JSON.stringify({ channelType: 'webrtc', externalClientId: clientId }),
    });
  }
}
