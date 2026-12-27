import React, { useEffect, useState } from 'react';
import { Replace, Check, X, AlertCircle, FileCode } from 'lucide-react';
import { api } from '../../api/client';
import { RenameReport } from '../../types';

interface RenameSymbolModalProps {
  open: boolean;
  initialWord: string;
  onFlushDirty?: () => Promise<void>;
  onClose: () => void;
  onApplied: (report: RenameReport) => void;
}

export const RenameSymbolModal: React.FC<RenameSymbolModalProps> = ({
  open,
  initialWord,
  onFlushDirty,
  onClose,
  onApplied,
}) => {
  const [oldName, setOldName] = useState(initialWord);
  const [newName, setNewName] = useState(initialWord);
  const [preview, setPreview] = useState<RenameReport | null>(null);
  const [checkedFiles, setCheckedFiles] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setOldName(initialWord);
    setNewName(initialWord);
    setPreview(null);
    setError('');
  }, [open, initialWord]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const runPreview = async () => {
    if (!oldName.trim() || !newName.trim() || oldName.trim() === newName.trim()) {
      setError('Enter a different valid identifier name to preview rename.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (onFlushDirty) await onFlushDirty();
      const rep = await api<RenameReport>('/api/refactor/rename', {
        method: 'POST',
        body: JSON.stringify({ oldName: oldName.trim(), newName: newName.trim(), dryRun: true }),
      });
      setPreview(rep);
      setCheckedFiles(new Set((rep.changes || []).map((c) => c.path)));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const applyRename = async () => {
    if (!preview || checkedFiles.size === 0) return;
    setBusy(true);
    setError('');
    try {
      if (onFlushDirty) await onFlushDirty();
      const rep = await api<RenameReport>('/api/refactor/rename', {
        method: 'POST',
        body: JSON.stringify({
          oldName: oldName.trim(),
          newName: newName.trim(),
          dryRun: false,
          includePaths: Array.from(checkedFiles),
        }),
      });
      onApplied(rep);
      onClose();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" data-testid="rename-symbol-modal" style={{ width: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Replace size={14} color="var(--accent-text)" /> Safe Symbol Rename <span className="kbd">⇧F6</span>
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={13} /></button>
        </div>

        <div style={{ padding: 12, borderBottom: '1px solid var(--border)', background: 'var(--bg-toolbar)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="input mono"
            style={{ width: 200 }}
            placeholder="Current symbol"
            value={oldName}
            onChange={(e) => setOldName(e.target.value)}
          />
          <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>→</span>
          <input
            autoFocus
            className="input mono"
            style={{ flex: 1, minWidth: 200 }}
            placeholder="New symbol name..."
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && runPreview()}
          />
          <button className="btn btn-primary btn-sm" disabled={busy || !newName.trim()} onClick={runPreview}>
            Preview Changes
          </button>
        </div>

        {error && (
          <div style={{ padding: '7px 12px', background: 'var(--red-soft)', color: 'var(--red)', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertCircle size={13} /> {error}
          </div>
        )}

        <div style={{ maxHeight: 420, overflow: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {!preview && (
            <div style={{ padding: 18, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 12 }}>
              Whole-word workspace rename with dry-run preview. Every modified file is automatically snapshot in <b>Local History</b> before saving so you can revert anytime.
            </div>
          )}
          {preview && preview.changes.length === 0 && (
            <div style={{ padding: 18, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
              No whole-word occurrences of <code className="mono">{preview.oldName}</code> found in workspace.
            </div>
          )}
          {preview?.changes.map((fc) => {
            const checked = checkedFiles.has(fc.path);
            return (
              <div key={fc.path} style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', background: 'var(--bg-panel)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '6px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)' }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
                    onChange={(e) => {
                      const next = new Set(checkedFiles);
                      if (e.target.checked) next.add(fc.path);
                      else next.delete(fc.path);
                      setCheckedFiles(next);
                    }}
                  />
                  <FileCode size={12.5} color="var(--cyan)" />
                  <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>{fc.relPath}</span>
                  <span className="pill pill-blue" style={{ marginLeft: 'auto' }}>{fc.count} hit(s)</span>
                </div>
                <div style={{ padding: '5px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {fc.matches.map((m, idx) => (
                    <div key={idx} className="mono" style={{ fontSize: 11, lineHeight: 1.45 }}>
                      <div style={{ color: 'var(--red)', background: 'var(--red-soft)', padding: '1px 6px', borderRadius: 4 }}>
                        L{m.line} − {m.before}
                      </div>
                      <div style={{ color: 'var(--green-bright)', background: 'var(--green-soft)', padding: '1px 6px', borderRadius: 4, marginTop: 2 }}>
                        L{m.line} + {m.after}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ padding: '9px 12px', borderTop: '1px solid var(--border)', background: 'var(--bg-toolbar)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {preview ? `${preview.totalOccurrences} occurrence(s) across ${preview.filesAffected} file(s) (${checkedFiles.size} selected)` : 'Press Enter to preview'}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn btn-sm" onClick={onClose}>Cancel</button>
            <button className="btn btn-success btn-sm" disabled={busy || !preview || checkedFiles.size === 0} onClick={applyRename}>
              <Check size={12} /> Refactor &amp; Apply ({checkedFiles.size})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
