import React from 'react';
import { MessageSquareIcon, PencilIcon, SmilePlusIcon, Trash2Icon } from './icons.js';
import { QUICK_EMOJI } from './emoji.js';
import { splitMentions } from './mentions.js';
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
  <span className="rt-chat-actions">
    {QUICK_EMOJI.slice(0, 3).map((e) => (
      <button
        key={e}
        type="button"
        title={`React ${e}`}
        onClick={() => onReact(msg.id, e)}
        className="rt-chat-actions-quick"
      >
        {e}
      </button>
    ))}
    <span className="rt-chat-react-wrap">
      <button type="button" title="React" onClick={onTogglePicker} className="rt-chat-actions-btn">
        <SmilePlusIcon size={15} />
      </button>
      {pickerOpen ? (
        <>
          <span className="rt-chat-scrim" onClick={onTogglePicker} />
          <span className="rt-chat-emoji-menu">
            {QUICK_EMOJI.map((e) => (
              <button key={e} type="button" onClick={() => onReact(msg.id, e)}>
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
      className="rt-chat-actions-btn"
    >
      <MessageSquareIcon size={15} />
    </button>
    {/* Yours only. The server checks the stored author too. */}
    {mine ? (
      <>
        <button type="button" title="Edit" onClick={() => onEdit?.(msg)} className="rt-chat-actions-btn">
          <PencilIcon size={14} />
        </button>
        <button type="button" title="Delete" onClick={() => onDelete?.(msg)} className="rt-chat-actions-btn">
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
    <span className="rt-chat-marks">
      {reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          onClick={() => onReact(msg.id, r.emoji)}
          title={(r.userIds ?? []).map(nameOf).join(', ') || 'React'}
          className={`rt-chat-pill${r.mine ? ' mine' : ''}`}
        >
          <span className="rt-chat-pill-emoji">{r.emoji}</span>
          {r.count}
        </button>
      ))}
      {msg.replyCount ? (
        <button type="button" onClick={() => onOpenThread(msg)} className="rt-chat-replies-btn">
          {msg.replyCount} {msg.replyCount === 1 ? 'reply' : 'replies'}
        </button>
      ) : null}
    </span>
  );
};

/** Message body with mentions marked and the (edited) tail. */
export const MessageText: React.FC<{ msg: ChatMessage; meId?: string }> = ({ msg, meId }) => (
  <span className="rt-chat-msg-text">
    {splitMentions(msg.text).map((part, i) =>
      part.kind === 'mention' ? (
        <span key={i} className={`rt-chat-mention${meId && part.userId === meId ? ' me' : ''}`}>
          {part.text}
        </span>
      ) : (
        <React.Fragment key={i}>{part.text}</React.Fragment>
      ),
    )}
    {msg.editedAt ? <span className="rt-chat-edited"> (edited)</span> : null}
  </span>
);
