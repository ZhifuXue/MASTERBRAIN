import React, { useEffect, useState } from 'react';
import { History, RotateCcw, Tag, X } from 'lucide-react';
import { api } from '../../api/client';
import { HistoryEntry } from '../../types';
import { MonacoDiffView } from '../editor/CodeEditor';
import { useDialog } from './DialogContext';

interface LocalHistoryModalProps {
  open: boolean;
  filePath: string;
  currentContent: string;
  language: string;
  theme: string;
  fontSize: number;
  onClose: () => void;
  onRestored: (newContent: string) => void;
}

export const LocalHistoryModal: React.FC<LocalHistoryModalProps> = ({
  open,
  filePath,
  currentContent,
  language,
  theme,
  fontSize,
  onClose,
  onRestored,
}) => {
  const { showPrompt, showConfirm } = useDialog();
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [selected, setSelected] = useState<HistoryEntry | null>(null);
  const [snapContent, setSnapContent] = useState('');
  const [busy, setBusy] = useState(false);

  const loadList = async () => {
    if (!filePath) return;
    try {
      const list = await api<HistoryEntry[]>(`/api/history/list?path=${encodeURIComponent(filePath)}`);
      setEntries(list || []);
      if (list?.length) {
        selectEntry(list[0]);
      } else {
        setSelected(null);
        setSnapContent('');
      }
    } catch {}
  };

  const selectEntry = async (entry: HistoryEntry) => {
    setSelected(entry);
    try {
      const r = await api<{ content: string }>(`/api/history/read?path=${encodeURIComponent(filePath)}&id=${encodeURIComponent(entry.id)}`);
      setSnapContent(r.content || '');
    } catch {
      setSnapContent('');
    }
  };

  useEffect(() => {
    if (open) loadList();
  }, [open, filePath]);

  if (!open) return null;

  const putLabel = async () => {
    if (!selected) return;
    const label = await showPrompt({
      title: '添加本地历史标签 · Local History Label',
      message: '为当前快照添加备注标签（例如 "重构前备份"）：',
      defaultValue: selected.label || '',
      placeholder: 'Before refactor',
    });
    if (label === null) return;
    const list = await api<HistoryEntry[]>('/api/history/label', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, id: selected.id, label }),
    });
    setEntries(list || []);
    setSelected((cur) => (cur ? { ...cur, label } : null));
  };

  const restore = async () => {
    if (!selected) return;
    const ok = await showConfirm({
      title: '恢复历史版本',
      message: '确定将当前文件回滚至该 Local History 快照版本吗？',
      confirmText: '恢复快照',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ content: string }>('/api/history/restore', {
        method: 'POST',
        body: JSON.stringify({ path: filePath, id: selected.id }),
      });
      onRestored(r.content);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ width: '90vw', height: '80vh' }} onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <History size={14} color="var(--accent-text)" /> Local History — {filePath.split(/[\\/]/).pop()}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn btn-sm" disabled={!selected} onClick={putLabel}><Tag size={12} /> Put Label</button>
            <button className="btn btn-primary btn-sm" disabled={!selected || busy} onClick={restore}>
              <RotateCcw size={12} /> Revert to Snapshot
            </button>
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '260px 1fr', minHeight: 0 }}>
          <div style={{ borderRight: '1px solid var(--border)', overflow: 'auto', padding: '6px 2px', background: 'var(--bg-panel-alt)' }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', padding: '2px 10px 6px', textTransform: 'uppercase' }}>
              Saved Revisions ({entries.length})
            </div>
            {entries.map((e) => {
              const dt = new Date(e.timestamp);
              const label = dt.toLocaleString();
              return (
                <div
                  key={e.id}
                  className={`tree-row ${selected?.id === e.id ? 'selected' : ''}`}
                  style={{ height: 'auto', flexDirection: 'column', alignItems: 'flex-start', padding: '6px 10px', gap: 2 }}
                  onClick={() => selectEntry(e)}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 600 }}>{label}</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, opacity: 0.8 }}>
                    <span>{e.size} B</span>
                    {e.label && <span className="pill pill-blue">{e.label}</span>}
                  </div>
                </div>
              );
            })}
            {entries.length === 0 && (
              <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
                No snapshots yet. JetLite automatically snapshots every file save locally (even without Git).
              </div>
            )}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <div style={{ padding: '4px 10px', fontSize: 11.5, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
              <span>Left: Selected Snapshot ({selected ? new Date(selected.timestamp).toLocaleTimeString() : '—'})</span>
              <span>Right: Current File</span>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <MonacoDiffView
                original={snapContent}
                modified={currentContent}
                language={language}
                theme={theme}
                fontSize={fontSize}
                readOnly={true}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
