import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';

/**
 * Thin server-side client for the Napster Companion API — the pieces the
 * Rope Team omniagent flow needs: knowledge-base + agent provisioning, tool
 * (function) creation, and minting the short-lived WebRTC connection token a
 * desktop hands to the Web SDK. The API key lives ONLY on the server, never
 * on member machines.
 *
 * Settings come from `config.ropeteam` (coder.json locally, Azure App
 * Configuration hosted — the repo's standard secret path), with the matching
 * ROPETEAM_* env vars as optional per-process overrides that win when set.
 */
const BASE = 'https://companion-api.napster.com';

/** Env override when set (non-empty), else the config value. */
const pick = (envVal: string | undefined, cfgVal: string): string =>
  (envVal ?? '').trim() || cfgVal || '';

export interface NapsterEnv {
  apiKey: string;
  companionId: string;
  voiceId: string;
  provider: string;
  functionIds: string[];
}

export interface CreateAgentInput {
  name: string;
  companionId: string;
  voiceId: string;
  language?: string;
  temperature?: number;
  knowledgeBaseId?: string;
  functionIds?: string[];
}

export interface CreateConnectionInput {
  instructions?: string;
  temperature?: number;
  externalClientId?: string;
}

export interface ConnectionResult {
  token: string;
  sessionId: string;
}

@Injectable()
export class NapsterClient {
  private readonly logger = new Logger(NapsterClient.name);

  constructor(private readonly cfg: AppConfigService) {}

  /** Resolved settings: config.ropeteam with ROPETEAM_* env overrides. */
  env(): NapsterEnv {
    const e = process.env;
    const c = this.cfg.ropeteam;
    const envFns = (e.ROPETEAM_NAPSTER_FUNCTION_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      apiKey: pick(e.ROPETEAM_NAPSTER_API_KEY, c.napsterApiKey),
      companionId: pick(e.ROPETEAM_NAPSTER_COMPANION_ID, c.napsterCompanionId),
      // Empty is meaningful: no voice pinned → the companion's own voice.
      voiceId: pick(e.ROPETEAM_NAPSTER_VOICE_ID, c.napsterVoiceId),
      provider: pick(e.ROPETEAM_NAPSTER_PROVIDER, c.napsterProvider) || 'azureOpenAI',
      functionIds: envFns.length ? envFns : c.napsterFunctionIds,
    };
  }

  isConfigured(): boolean {
    const { apiKey, companionId } = this.env();
    return !!apiKey && !!companionId;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { apiKey } = this.env();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Napster is not configured on this server (ROPETEAM_NAPSTER_API_KEY missing)',
      );
    }
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep raw text */
    }
    if (!res.ok) {
      const detail = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
      this.logger.warn(`${method} ${path} -> ${res.status}: ${detail.slice(0, 400)}`);
      throw new ServiceUnavailableException(`Napster ${method} ${path} failed (${res.status})`);
    }
    return parsed as T;
  }

  /** POST /public/knowledge-bases — one collection per member. Returns its id. */
  async createKnowledgeBase(name: string): Promise<string> {
    const { provider } = this.env();
    const res = await this.request<{ id?: string; knowledgeBaseId?: string }>(
      'POST',
      '/public/knowledge-bases',
      { name, provider },
    );
    const id = res.id ?? res.knowledgeBaseId;
    if (!id) throw new ServiceUnavailableException('Napster returned no knowledge-base id');
    return id;
  }

  /** POST /public/agents — the member's omniagent (shared companion + own KB + shared tools). */
  async createAgent(input: CreateAgentInput): Promise<string> {
    const body: Record<string, unknown> = {
      companionId: input.companionId,
      name: input.name,
      language: input.language ?? 'en',
      providerSettings: { temperature: input.temperature ?? 0.7 },
    };
    // Only pin a voice when one is configured — omitted, the platform uses
    // the companion's own voice.
    if (input.voiceId) body.voiceId = input.voiceId;
    if (input.knowledgeBaseId) body.knowledgeBaseId = input.knowledgeBaseId;
    if (input.functionIds && input.functionIds.length) body.functions = input.functionIds;
    const res = await this.request<{ id?: string; agentId?: string }>(
      'POST',
      '/public/agents',
      body,
    );
    const id = res.id ?? res.agentId;
    if (!id) throw new ServiceUnavailableException('Napster returned no agent id');
    return id;
  }

  /**
   * POST /public/agents/{agentId}/connections — mint the short-lived WebRTC
   * token the desktop SDK joins with. Tools/knowledge/voice are inherited from
   * the agent; per-call instructions ride in providerConfig.settings (the same
   * shape the raw /public/connections endpoint uses).
   */
  async createAgentConnection(
    agentId: string,
    input: CreateConnectionInput,
  ): Promise<ConnectionResult> {
    const body: Record<string, unknown> = {
      channelType: 'webrtc',
      tags: { app: 'ropeteam-checkin' },
    };
    if (input.externalClientId) body.externalClientId = String(input.externalClientId).slice(0, 32);
    if (input.instructions || input.temperature !== undefined) {
      body.providerConfig = {
        settings: {
          ...(input.instructions ? { instructions: input.instructions } : {}),
          temperature: input.temperature ?? 0.7,
        },
      };
    }
    const res = await this.request<{ token?: string; connection?: { id?: string } }>(
      'POST',
      `/public/agents/${agentId}/connections`,
      body,
    );
    if (!res.token) throw new ServiceUnavailableException('Napster returned no connection token');
    return { token: res.token, sessionId: res.connection?.id ?? '' };
  }

  /**
   * POST /public/knowledge-bases/{kbId}/files — ingest a file the platform
   * fetches from a (publicly reachable) URL. `summary` drives retrieval
   * accuracy, per the docs. Returns the file id for later rolling deletion.
   */
  async uploadKnowledgeFile(
    kbId: string,
    input: { url: string; summary?: string },
  ): Promise<string> {
    const res = await this.request<{ id?: string; fileId?: string }>(
      'POST',
      `/public/knowledge-bases/${kbId}/files`,
      input,
    );
    const id = res.id ?? res.fileId;
    if (!id) throw new ServiceUnavailableException('Napster returned no knowledge file id');
    return id;
  }

  /** DELETE a knowledge file — tolerant of 404 (already gone is success). */
  async deleteKnowledgeFile(kbId: string, fileId: string): Promise<void> {
    try {
      await this.request('DELETE', `/public/knowledge-bases/${kbId}/files/${fileId}`);
    } catch (err) {
      // Rolling replacement must not fail because the previous file vanished.
      this.logger.warn(`deleteKnowledgeFile ${fileId} failed (continuing): ${String(err)}`);
    }
  }

  /**
   * POST /public/functions — create an explicit-flow tool. Wire shape (probed
   * against the live API): the definition rides under `data`, while flow/url/
   * headers/prompt are TOP-LEVEL siblings. The returned id IS the function
   * name, so re-creating under the same name yields the same id.
   */
  async createFunction(input: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    url: string;
    headers?: Record<string, string>;
    prompt?: string;
  }): Promise<string> {
    const res = await this.request<{ id?: string; functionId?: string }>(
      'POST',
      '/public/functions',
      {
        data: { name: input.name, description: input.description, parameters: input.parameters },
        flow: 'explicit',
        url: input.url,
        headers: input.headers ?? {},
        ...(input.prompt ? { prompt: input.prompt } : {}),
      },
    );
    const id = res.id ?? res.functionId;
    if (!id) throw new ServiceUnavailableException('Napster returned no function id');
    return id;
  }
}
