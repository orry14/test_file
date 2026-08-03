import React, { useRef, useState } from 'react';
import {
  Download,
  FileUp,
  Loader2,
  X,
  Check,
  AlertTriangle,
  SkipForward,
  type LucideIcon,
} from 'lucide-react';
import { usersApi, ApiError, type RosterImportResult } from '@services/api';

/* Shared button recipes — the same token classes the Settings/Tasks pages use. */
const BTN_PRIMARY =
  'inline-flex h-11 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-70';
const BTN_SECONDARY =
  'inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-70';

interface ImportRosterModalProps {
  onClose: () => void;
  /** Called after a successful import so the parent can refresh the roster. */
  onImported: (result: RosterImportResult) => void;
}

/**
 * Bulk roster import — the UI for `POST /api/users/import`. Standalone and
 * self-contained: download the CSV template, pick a filled-in file, upload, and
 * see a per-row summary (created / skipped / errors). Purely additive — it
 * touches no existing component.
 */
export const ImportRosterModal: React.FC<ImportRosterModalProps> = ({ onClose, onImported }) => {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RosterImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const downloadTemplate = async () => {
    setError(null);
    setDownloading(true);
    try {
      await usersApi.downloadImportTemplate();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not download the template.');
    } finally {
      setDownloading(false);
    }
  };

  const submit = async () => {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const res = await usersApi.importRoster(file);
      setResult(res);
      onImported(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import failed — please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[88vh] w-full max-w-md flex-col overflow-y-auto rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Import roster"
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="n-h4 text-text-primary">Import roster</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
          >
            <X size={18} />
          </button>
        </div>

        {result ? (
          <ImportSummary result={result} onDone={onClose} />
        ) : (
          <>
            <p className="n-p3 text-text-secondary">
              Add people to your organization in bulk. Download the template, fill in one person
              per row — email and name, with optional role and manager columns — then upload it.
              Everyone joins the org; teams are assigned separately.
            </p>

            {/* Step 1 — template */}
            <button
              type="button"
              onClick={downloadTemplate}
              disabled={downloading}
              className={`${BTN_SECONDARY} mt-4 w-full`}
            >
              {downloading ? (
                <Loader2 size={16} className="mr-2 animate-spin" />
              ) : (
                <Download size={16} className="mr-2" />
              )}
              Download CSV template
            </button>

            {/* Step 2 — file picker */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                setError(null);
                setFile(e.target.files?.[0] ?? null);
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-3 flex w-full items-center gap-3 rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-4 py-3 text-left transition-colors hover:bg-white/5"
            >
              <FileUp size={18} className="shrink-0 text-text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block truncate n-p3 text-text-primary">
                  {file ? file.name : 'Choose a CSV file…'}
                </span>
                <span className="block n-label-regular text-text-muted">
                  {file ? `${(file.size / 1024).toFixed(1)} KB` : 'Exported from Excel / Sheets'}
                </span>
              </span>
            </button>

            {error && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-error-border bg-error-bg px-3 py-2 n-p3 text-error">
                <AlertTriangle size={15} className="shrink-0" />
                {error}
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={onClose} className={BTN_SECONDARY}>
                Cancel
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={!file || busy}
                className={BTN_PRIMARY}
              >
                {busy && <Loader2 size={16} className="mr-2 animate-spin" />}
                Import
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

/** Post-import per-row summary. */
const ImportSummary: React.FC<{ result: RosterImportResult; onDone: () => void }> = ({
  result,
  onDone,
}) => (
  <div className="flex flex-col gap-3">
    <div className="grid grid-cols-3 gap-2">
      <Stat label="Added" value={result.created.length} tone="ok" icon={Check} />
      <Stat label="Skipped" value={result.skipped.length} tone="muted" icon={SkipForward} />
      <Stat label="Errors" value={result.errors.length} tone="error" icon={AlertTriangle} />
    </div>

    {result.skipped.length > 0 && (
      <Section title="Skipped (already in the organization)">
        {result.skipped.map((s) => (
          <li key={s.email} className="n-label-regular text-text-muted">
            <span className="text-text-secondary">{s.email}</span> — {s.reason}
          </li>
        ))}
      </Section>
    )}

    {result.errors.length > 0 && (
      <Section title="Errors">
        {result.errors.map((e, i) => (
          <li key={`${e.row}-${i}`} className="n-label-regular text-error">
            Row {e.row}
            {e.email ? ` (${e.email})` : ''} — {e.reason}
          </li>
        ))}
      </Section>
    )}

    <button
      type="button"
      onClick={onDone}
      className={`${BTN_PRIMARY} mt-2 w-full`}
    >
      Done
    </button>
  </div>
);

const Stat: React.FC<{
  label: string;
  value: number;
  tone: 'ok' | 'muted' | 'error';
  icon: LucideIcon;
}> = ({ label, value, tone, icon: Icon }) => {
  const color =
    tone === 'ok' ? 'text-success' : tone === 'error' ? 'text-error' : 'text-text-muted';
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 px-3 py-3 text-center">
      <Icon size={15} className={`mx-auto mb-1 ${color}`} />
      <div className={`n-h4 ${color}`}>{value}</div>
      <div className="n-label-regular text-text-muted">{label}</div>
    </div>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
    <p className="mb-1.5 n-label-medium text-text-secondary">{title}</p>
    <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">{children}</ul>
  </div>
);
