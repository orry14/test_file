import React from 'react';
import { MessageSquareIcon, PencilIcon, SmilePlusIcon, Trash2Icon } from './icons.js';
import { QUICK_EMOJI } from './emoji.js';
import { splitMentions } from './mentions.js';
import { renderInline } from './richtext.js';
import type { ChatMessage } from './types.js';

/**
 * Slack's shape: the ACTIONS are a toolbar that appears on hover at the top
 * right of the message, and only the reaction PILLS sit under the text. A
 * permanent "Reply" under every line puts a control where content belongs and
 * doubles the height of a one-word message.
 */
export const HoverActions: React.FC<{
  msg: ChatMessage;
  onReact: (id: string, emoji: string) => void;
  onOpenThread: (m: ChatMessage) => void;
  pickerOpen: boolean;
  onTogglePicker: () => void;
  mine?: boolean;
  onEdit?: (m: ChatMessage) => void;
  onDelete?: (m: ChatMessage) => void;
}> = ({ msg, onReact, onOpenThread, pickerOpen, onTogglePicker, mine, onEdit, onDelete }) => (
  <span className="absolute -top-3 right-2 z-20 hidden items-center gap-0.5 rounded-lg border border-white/10 bg-background p-0.5 shadow-lg group-hover:flex">
    {QUICK_EMOJI.slice(0, 3).map((e) => (
      <button
        key={e}
        type="button"
        title={`React ${e}`}
        onClick={() => onReact(msg.id, e)}
        className="rounded px-1.5 py-1 text-[15px] leading-none hover:bg-white/10"
      >
        {e}
      </button>
    ))}
    <span className="relative inline-flex">
      <button
        type="button"
        title="React"
        onClick={onTogglePicker}
        className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary"
      >
        <SmilePlusIcon size={15} />
      </button>
      {pickerOpen ? (
        <>
          <span className="fixed inset-0 z-40" onClick={onTogglePicker} />
          <span className="absolute right-0 top-full z-50 mt-1 flex gap-0.5 rounded-xl border border-white/10 bg-background p-1.5 shadow-xl">
            {QUICK_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                className="rounded-lg px-1.5 py-1 text-[17px] leading-none hover:bg-white/10"
                onClick={() => onReact(msg.id, e)}
              >
                {e}
              </button>
            ))}
          </span>
        </>
      ) : null}
    </span>
    <button
      type="button"
      title="Reply in thread"
      onClick={() => onOpenThread(msg)}
      className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary"
    >
      <MessageSquareIcon size={15} />
    </button>
    {/* Yours only. The server checks the stored author too. */}
    {mine ? (
      <>
        <button type="button" title="Edit" onClick={() => onEdit?.(msg)} className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary">
          <PencilIcon size={14} />
        </button>
        <button type="button" title="Delete" onClick={() => onDelete?.(msg)} className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary">
          <Trash2Icon size={14} />
        </button>
      </>
    ) : null}
  </span>
);

/** Pills and the reply count — content, so always visible when they exist. */
export const MessageMarks: React.FC<{
  msg: ChatMessage;
  onReact: (id: string, emoji: string) => void;
  onOpenThread: (m: ChatMessage) => void;
  nameOf: (userId: string) => string;
}> = ({ msg, onReact, onOpenThread, nameOf }) => {
  const reactions = msg.reactions ?? [];
  if (!reactions.length && !msg.replyCount) return null;
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5">
      {reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          onClick={() => onReact(msg.id, r.emoji)}
          title={(r.userIds ?? []).map(nameOf).join(', ') || 'React'}
          className={
            'inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-[11px] tabular-nums transition ' +
            (r.mine
              ? 'border-primary/45 bg-primary/15 text-primary'
              : 'border-white/10 bg-white/5 text-text-secondary hover:bg-white/10')
          }
        >
          <span className="text-xs leading-none">{r.emoji}</span>
          {r.count}
        </button>
      ))}
      {msg.replyCount ? (
        <button
          type="button"
          onClick={() => onOpenThread(msg)}
          className="inline-flex h-[22px] items-center rounded-full px-2 text-[11px] text-primary hover:bg-white/10"
        >
          {msg.replyCount} {msg.replyCount === 1 ? 'reply' : 'replies'}
        </button>
      ) : null}
    </span>
  );
};

/** Message body with mentions marked and the (edited) tail. */
export const MessageText: React.FC<{ msg: ChatMessage; meId?: string }> = ({ msg, meId }) => (
  <span className="whitespace-pre-wrap text-sm text-text-secondary">
    {splitMentions(msg.text).map((part, i) =>
      part.kind === 'mention' ? (
        <span
          key={i}
          className={
            'rounded px-1 font-medium ' +
            (meId && part.userId === meId ? 'bg-primary/20 text-primary' : 'bg-white/10 text-text-primary')
          }
        >
          {part.text}
        </span>
      ) : (
        <React.Fragment key={i}>{renderInline(part.text, `t${i}`)}</React.Fragment>
      ),
    )}
    {msg.editedAt ? <span className="text-[11px] text-text-muted opacity-60"> (edited)</span> : null}
  </span>
);
