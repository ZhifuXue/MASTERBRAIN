import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle, HelpCircle, Info, X } from 'lucide-react';

export interface PromptOptions {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
  multiline?: boolean;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export interface AlertOptions {
  title?: string;
  message: string;
  confirmText?: string;
}

interface DialogApi {
  showPrompt: (opts: PromptOptions) => Promise<string | null>;
  showConfirm: (opts: ConfirmOptions | string) => Promise<boolean>;
  showAlert: (opts: AlertOptions | string) => Promise<void>;
}

type QueueItem =
  | { kind: 'prompt'; opts: PromptOptions; resolve: (val: string | null) => void }
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (val: boolean) => void }
  | { kind: 'alert'; opts: AlertOptions; resolve: () => void };

const DialogContext = createContext<DialogApi | null>(null);

export const useDialog = (): DialogApi => {
  const ctx = useContext(DialogContext);
  if (!ctx) {
    throw new Error('useDialog must be used inside <DialogProvider>');
  }
  return ctx;
};

export const DialogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [inputVal, setInputVal] = useState('');
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  const active = queue[0] || null;

  useEffect(() => {
    if (active?.kind === 'prompt') {
      setInputVal(active.opts.defaultValue ?? '');
      const t = setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        }
      }, 25);
      return () => clearTimeout(t);
    }
  }, [active]);

  const popNext = useCallback(() => {
    setQueue((prev) => prev.slice(1));
  }, []);

  const showPrompt = useCallback((opts: PromptOptions): Promise<string | null> => {
    return new Promise((resolve) => {
      setQueue((prev) => [...prev, { kind: 'prompt', opts, resolve }]);
    });
  }, []);

  const showConfirm = useCallback((raw: ConfirmOptions | string): Promise<boolean> => {
    const opts: ConfirmOptions = typeof raw === 'string' ? { message: raw } : raw;
    return new Promise((resolve) => {
      setQueue((prev) => [...prev, { kind: 'confirm', opts, resolve }]);
    });
  }, []);

  const showAlert = useCallback((raw: AlertOptions | string): Promise<void> => {
    const opts: AlertOptions = typeof raw === 'string' ? { message: raw } : raw;
    return new Promise((resolve) => {
      setQueue((prev) => [...prev, { kind: 'alert', opts, resolve }]);
    });
  }, []);

  const handleConfirm = useCallback(() => {
    if (!active) return;
    if (active.kind === 'prompt') {
      active.resolve(inputVal);
    } else if (active.kind === 'confirm') {
      active.resolve(true);
    } else {
      active.resolve();
    }
    popNext();
  }, [active, inputVal, popNext]);

  const handleCancel = useCallback(() => {
    if (!active) return;
    if (active.kind === 'prompt') {
      active.resolve(null);
    } else if (active.kind === 'confirm') {
      active.resolve(false);
    } else {
      active.resolve();
    }
    popNext();
  }, [active, popNext]);

  // Capture-phase keyboard shield: prevents Escape / Enter from leaking to underlying parent modals!
  useEffect(() => {
    if (!active) return;
    const onCaptureKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        handleCancel();
      } else if (e.key === 'Enter' && (active.kind !== 'prompt' || !active.opts.multiline || e.ctrlKey || e.metaKey)) {
        // Allow clicking explicitly focused Cancel button via Enter
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.getAttribute('data-testid') === 'ide-dialog-cancel') {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          handleCancel();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        handleConfirm();
      }
    };
    window.addEventListener('keydown', onCaptureKeyDown, true);
    return () => window.removeEventListener('keydown', onCaptureKeyDown, true);
  }, [active, handleCancel, handleConfirm]);

  return (
    <DialogContext.Provider value={{ showPrompt, showConfirm, showAlert }}>
      {children}
      {active && (
        <div
          className="modal-backdrop"
          data-testid="ide-dialog-backdrop"
          style={{ zIndex: 13000 }}
          onClick={handleCancel}
          tabIndex={-1}
        >
          <div
            className="modal"
            style={{ width: 460, maxWidth: '92vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                {active.kind === 'confirm' && active.opts.danger ? (
                  <AlertTriangle size={16} color="var(--red)" />
                ) : active.kind === 'confirm' ? (
                  <HelpCircle size={16} color="var(--accent-hover)" />
                ) : (
                  <Info size={16} color="var(--accent-hover)" />
                )}
                <span>
                  {active.kind === 'prompt'
                    ? active.opts.title
                    : active.opts.title || (active.kind === 'confirm' ? '确认操作 · Confirm' : '提示 · Notice')}
                </span>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={handleCancel} title="Close (Esc)">
                <X size={14} />
              </button>
            </div>

            <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {active.opts.message && (
                <div
                  style={{
                    fontSize: 12.5,
                    lineHeight: 1.55,
                    color: 'var(--text-primary)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {active.opts.message}
                </div>
              )}

              {active.kind === 'prompt' && (
                active.opts.multiline ? (
                  <textarea
                    ref={(el) => { inputRef.current = el; }}
                    className="input"
                    rows={4}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 12.5 }}
                    placeholder={active.opts.placeholder || ''}
                    value={inputVal}
                    onChange={(e) => setInputVal(e.target.value)}
                  />
                ) : (
                  <input
                    ref={(el) => { inputRef.current = el; }}
                    className="input"
                    style={{ width: '100%', padding: '7px 10px', fontSize: 13 }}
                    placeholder={active.opts.placeholder || ''}
                    value={inputVal}
                    onChange={(e) => setInputVal(e.target.value)}
                  />
                )
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                {active.kind !== 'alert' && (
                  <button className="btn" data-testid="ide-dialog-cancel" onClick={handleCancel}>
                    {active.opts.cancelText || '取消 (Esc)'}
                  </button>
                )}
                <button
                  className="btn btn-primary"
                  data-testid="ide-dialog-confirm"
                  autoFocus={active.kind !== 'prompt'}
                  style={
                    active.kind === 'confirm' && active.opts.danger
                      ? { background: 'var(--red)', borderColor: 'var(--red)' }
                      : undefined
                  }
                  onClick={handleConfirm}
                >
                  {active.opts.confirmText || '确定 (Enter)'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </DialogContext.Provider>
  );
};
