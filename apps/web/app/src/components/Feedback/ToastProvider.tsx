import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { CheckCircle2, XCircle, Info, X, type LucideIcon } from 'lucide-react';

type ToastVariant = 'success' | 'error' | 'info';

interface Toast {
  id: number;
  message: string;
  variant: ToastVariant;
}

interface ToastContextValue {
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const AUTO_DISMISS_MS = 4000;

const VARIANT_META: Record<ToastVariant, { icon: LucideIcon; color: string; bg: string; border: string }> = {
  success: { icon: CheckCircle2, color: 'var(--color-success)', bg: 'var(--color-success-bg)', border: 'var(--color-success-border)' },
  error: { icon: XCircle, color: 'var(--color-error)', bg: 'var(--color-error-bg)', border: 'var(--color-error-border)' },
  info: { icon: Info, color: 'var(--color-info)', bg: 'var(--color-info-bg)', border: 'var(--color-info-border)' },
};

/**
 * Transient success/error/info feedback after an action — e.g. creating a
 * task previously just closed the modal with no confirmation. Context + hook
 * rather than a Redux slice: this is ephemeral UI state, not domain data
 * worth persisting or selecting elsewhere.
 */
export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (message: string, variant: ToastVariant) => {
      const id = nextId.current++;
      setToasts((prev) => [...prev, { id, message, variant }]);
      setTimeout(() => dismiss(id), AUTO_DISMISS_MS);
    },
    [dismiss],
  );

  const value: ToastContextValue = {
    success: (message) => push(message, 'success'),
    error: (message) => push(message, 'error'),
    info: (message) => push(message, 'info'),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-5 right-5 z-[100] flex flex-col gap-2">
        {toasts.map((t) => {
          const meta = VARIANT_META[t.variant];
          const Icon = meta.icon;
          return (
            <div
              key={t.id}
              role="status"
              className="animate-fade-in-up pointer-events-auto flex w-80 items-start gap-2.5 rounded-2xl border bg-card-elevated p-3.5 shadow-xl"
              style={{ borderColor: meta.border }}
            >
              <span
                className="grid h-7 w-7 shrink-0 place-items-center rounded-full"
                style={{ backgroundColor: meta.bg, color: meta.color }}
              >
                <Icon size={15} />
              </span>
              <p className="mt-0.5 min-w-0 flex-1 n-p3 text-text-primary">{t.message}</p>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                aria-label="Dismiss"
                className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-text-muted transition-colors hover:bg-white/10 hover:text-text-primary"
              >
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export const useToast = (): ToastContextValue => {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within a ToastProvider');
  return ctx;
};

export default ToastProvider;
