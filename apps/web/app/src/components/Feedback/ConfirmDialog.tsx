import React, { useEffect } from 'react';
import { AlertTriangle, Trash2, X, type LucideIcon } from 'lucide-react';

interface ConfirmDialogProps {
  title: string;
  /** The consequence, stated plainly. Bold the thing being destroyed. */
  message: React.ReactNode;
  confirmLabel: string;
  /** Icon on the confirm button. Defaults to a bin for destructive actions;
      pass another (e.g. LogOut) for non-delete confirmations. */
  confirmIcon?: LucideIcon;
  /** Shown on the confirm button while the delete is in flight. */
  busyLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Destructive-action confirmation. Every delete/remove control routes through
 * this so a bin click can never destroy anything on its own — the click arms,
 * the dialog commits.
 */
const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel,
  confirmIcon: ConfirmIcon = Trash2,
  busyLabel,
  busy = false,
  onConfirm,
  onClose,
}) => {
  // Escape cancels — the safe direction. Blocked mid-flight so a stray key
  // doesn't tear the dialog down while the request is still out.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={() => !busy && onClose()}
      role="presentation"
    >
      <div
        className="flex w-full max-w-md flex-col rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="n-h4 text-text-primary">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-error-border bg-error-bg text-error">
              <AlertTriangle size={18} />
            </span>
            <p className="n-p3 text-text-secondary">{message}</p>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className="inline-flex h-11 items-center justify-center rounded-xl bg-error px-4 text-sm font-semibold text-white transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ConfirmIcon size={15} className="mr-2" />
              {busy ? (busyLabel ?? 'Deleting…') : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ConfirmDialog;
