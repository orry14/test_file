import { Injectable } from '@nestjs/common';
import type { ChatMessage } from './chat.types.js';

/**
 * What travels between the process that RECEIVED a write and the processes
 * holding subscriber connections.
 *
 * `orgId` is carried explicitly rather than read from ambient scope at delivery
 * time: fan-out happens outside the request that produced it, so there is no
 * ambient tenant then. Every consumer must gate on it.
 */
export interface ChatStreamEvent {
  orgId: string;
  /** Absent on `notification`. */
  threadKey?: string;
  kind: 'message' | 'typing' | 'reaction' | 'read' | 'notification' | 'work';
  /** Present for `message`. The stream is an accelerator; REST stays canonical. */
  message?: ChatMessage;
  /**
   * `typing`: who is typing — never stored anywhere.
   * `read` / `notification`: the ONE user the event is addressed to; the
   * registry delivers on every connection they hold and to nobody else.
   */
  userId?: string;
  /**
   * Present for `reaction`. Carries only the tally, never who reacted: the
   * `mine` flag is per reader and cannot be broadcast, so each client resolves
   * it against its own state or the next read.
   */
  reaction?: { messageId: string; reactions: { emoji: string; count: number }[] };
  /** Present for `notification` — the stored record, as the list endpoint returns it. */
  notification?: unknown;
  /** Present for `work` — card summaries changed for a project room. Only
   *  the pointer travels: WHICH project changed, never who or a turn of it.
   *  Naming the member here would broadcast hideFromPeers people to every
   *  room subscriber; the Work tab re-fetches through the visibility door. */
  work?: { projectKey: string };
}

/**
 * The seam where Redis slots in.
 *
 * One instance needs no broker at all: the write and the subscriber live in the
 * same process, so an in-memory emitter is not a shortcut, it is the correct
 * implementation. A second instance changes exactly one thing — the write may
 * land on a process that holds none of the recipients' connections — and that
 * is what a Redis pub/sub implementation of THIS interface fixes, with nothing
 * else in the chat code aware that it happened.
 *
 * Deliberately not EventEmitter2: the app-wide bus is for domain events that
 * listeners react to. This is transport plumbing, and giving it its own narrow
 * interface is what keeps the Redis swap to one file.
 */
@Injectable()
export abstract class ChatStreamBus {
  abstract publish(evt: ChatStreamEvent): void;
  abstract subscribe(handler: (evt: ChatStreamEvent) => void): () => void;
}

/** Single-instance implementation: deliver straight to local subscribers. */
@Injectable()
export class InProcessChatStreamBus extends ChatStreamBus {
  private readonly handlers = new Set<(evt: ChatStreamEvent) => void>();

  override publish(evt: ChatStreamEvent): void {
    for (const h of this.handlers) {
      // One bad subscriber must not stop delivery to the rest.
      try {
        h(evt);
      } catch {
        /* a dead socket is dropped by the registry's own write guard */
      }
    }
  }

  override subscribe(handler: (evt: ChatStreamEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
}
