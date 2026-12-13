import React, { useEffect, useState } from 'react';
import {
  FolderSync, FileDiff, Binary, ArrowRight, ArrowLeft, RefreshCw,
  FolderOpen, Save, Check, Trash2, Sparkles
} from 'lucide-react';
import { api } from '../../api/client';
import { MonacoDiffView } from '../editor/CodeEditor';
import { useDialog } from '../modals/DialogContext';

interface BeyondComparePanelProps {
  workspaceRoot: string;
  initialLeftPath?: string;
  initialLeftText?: string;
  initialIsDir?: boolean;
  theme: string;
  fontSize: number;
}

export const BeyondComparePanel: React.FC<BeyondComparePanelProps> = ({
  workspaceRoot,
  initialLeftPath,
  initialLeftText,
  initialIsDir,
  theme,
  fontSize,
}) => {
  const { showPrompt, showConfirm } = useDialog();
  const [mode, setMode] = useState<'folder' | 'text' | 'hex'>(initialLeftText || initialIsDir === false ? 'text' : 'folder');

  // Folder Compare State
  const [leftDir, setLeftDir] = useState(initialIsDir ? (initialLeftPath || workspaceRoot) : workspaceRoot);
  const [rightDir, setRightDir] = useState(workspaceRoot);
  const [cmpMethod, setCmpMethod] = useState<'quick' | 'crc32' | 'sha256'>('sha256');
  const [filter, setFilter] = useState<'all' | 'diff' | 'same' | 'left' | 'right'>('all');
  const [folderResult, setFolderResult] = useState<any>(null);
  const [selectedRels, setSelectedRels] = useState<Set<string>>(new Set());
  const [syncLog, setSyncLog] = useState<string>('');
  const [loading, setLoading] = useState(false);

  // Text Compare State
  const [leftFile, setLeftFile] = useState(initialIsDir === false ? (initialLeftPath || '') : '');
  const [rightFile, setRightFile] = useState('');
  const [leftText, setLeftText] = useState(initialLeftText || '');
  const [rightText, setRightText] = useState('');
  const [ignoreWS, setIgnoreWS] = useState(false);
  const [ignoreCase, setIgnoreCase] = useState(false);
  const [textBlocks, setTextBlocks] = useState<any[]>([]);
  const [showChunkTools, setShowChunkTools] = useState(false);

  // Hex Compare State
  const [hexLeft, setHexLeft] = useState('');
  const [hexRight, setHexRight] = useState('');
  const [hexOffset, setHexOffset] = useState(0);
  const [hexResult, setHexResult] = useState<any>(null);

  useEffect(() => {
    if (initialLeftText) {
      setLeftText(initialLeftText);
      setLeftFile('');
      setMode('text');
      return;
    }
    if (initialLeftPath) {
      if (initialIsDir) {
        setLeftDir(initialLeftPath);
        setMode('folder');
      } else {
        setLeftFile(initialLeftPath);
        loadTextFile(initialLeftPath, 'left');
        setMode('text');
      }
    }
  }, [initialLeftPath, initialLeftText, initialIsDir]);

  const pickFolder = async (setter: (p: string) => void) => {
    if (window.jetlite?.openFolderDialog) {
      const p = await window.jetlite.openFolderDialog();
      if (p) setter(p);
    } else {
      const p = await showPrompt({
        title: '选择对比目录 · Select Folder',
        message: '请输入要对比的文件夹路径：',
        defaultValue: workspaceRoot || '',
      });
      if (p && p.trim()) setter(p.trim());
    }
  };

  const pickFile = async (side: 'left' | 'right', target: 'text' | 'hex') => {
    let p: string | null = null;
    if (window.jetlite?.openFileDialog) {
      p = await window.jetlite.openFileDialog();
    } else {
      p = await showPrompt({
        title: '选择对比文件 · Select File',
        message: '请输入要对比的文件路径：',
        defaultValue: workspaceRoot || '',
      });
    }
    if (!p || !p.trim()) return;
    p = p.trim();
    if (target === 'hex') {
      if (side === 'left') setHexLeft(p);
      else setHexRight(p);
    } else {
      if (side === 'left') {
        setLeftFile(p);
        await loadTextFile(p, 'left');
      } else {
        setRightFile(p);
        await loadTextFile(p, 'right');
      }
    }
  };

  const loadTextFile = async (p: string, side: 'left' | 'right') => {
    try {
      const fc = await api<any>(`/api/fs/read?path=${encodeURIComponent(p)}`);
      if (fc.isBinary) {
        if (side === 'left') setHexLeft(p);
        else setHexRight(p);
        setMode('hex');
        return;
      }
      if (side === 'left') setLeftText(fc.content || '');
      else setRightText(fc.content || '');
    } catch (e: any) {
      setSyncLog(`Load error: ${e.message}`);
    }
  };

  const runFolderCompare = async () => {
    setLoading(true);
    setSyncLog('');
    try {
      const res = await api<any>('/api/compare/folders', {
        method: 'POST',
        body: JSON.stringify({ leftDir, rightDir, mode: cmpMethod, ignoreHidden: false, ignoreIgnored: true }),
      });
      setFolderResult(res);
      setSelectedRels(new Set());
    } catch (e: any) {
      setSyncLog(`Error: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const runSync = async (direction: string, dryRun: boolean) => {
    const rels = Array.from(selectedRels);
    if (!dryRun) {
      const ok = await showConfirm({
        title: '目录同步确认 · Folder Sync',
        message: `确定对 ${rels.length ? rels.length + ' 个选中项' : '所有差异文件'} 执行 "${direction}" 同步操作吗？`,
        confirmText: '执行同步',
      });
      if (!ok) return;
    }
    try {
      const actions = await api<any[]>('/api/compare/sync', {
        method: 'POST',
        body: JSON.stringify({ leftDir, rightDir, direction, relPaths: rels, dryRun }),
      });
      setSyncLog(`${dryRun ? '[DRY RUN] ' : ''}${actions.length} action(s): ${actions.slice(0, 6).map((a) => `${a.action} ${a.relPath} (${a.status})`).join('; ')}`);
      if (!dryRun) await runFolderCompare();
    } catch (e: any) {
      setSyncLog(`Sync error: ${e.message}`);
    }
  };

  const computeTextBlocks = async () => {
    const res = await api<any>('/api/compare/text', {
      method: 'POST',
      body: JSON.stringify({ leftText, rightText, ignoreWhitespace: ignoreWS, ignoreCase, ignoreEol: true }),
    });
    setTextBlocks(res.blocks || []);
    setShowChunkTools(true);
  };

  const applyBlock = (blockId: number, dir: 'l2r' | 'r2l') => {
    const updated = textBlocks.map((b) => {
      if (b.id !== blockId) return b;
      if (dir === 'l2r') return { ...b, rightLines: [...b.leftLines], type: 'equal' };
      return { ...b, leftLines: [...b.rightLines], type: 'equal' };
    });
    setTextBlocks(updated);
    if (dir === 'l2r') {
      setRightText(updated.flatMap((b) => b.rightLines).join('\n'));
    } else {
      setLeftText(updated.flatMap((b) => b.leftLines).join('\n'));
    }
  };

  const formatBothJSON = () => {
    try { setLeftText(JSON.stringify(JSON.parse(leftText), null, 2)); } catch {}
    try { setRightText(JSON.stringify(JSON.parse(rightText), null, 2)); } catch {}
  };

  const runHexCompare = async (offset = hexOffset) => {
    if (!hexLeft || !hexRight) return;
    try {
      const res = await api<any>('/api/compare/hex', {
        method: 'POST',
        body: JSON.stringify({ leftPath: hexLeft, rightPath: hexRight, offset, length: 1024 }),
      });
      setHexOffset(offset);
      setHexResult(res);
    } catch (e: any) {
      setSyncLog(`Hex compare error: ${e.message}`);
    }
  };

  const filteredItems = (folderResult?.items || []).filter((it: any) => {
    if (filter === 'diff') return it.status !== 'same';
    if (filter === 'same') return it.status === 'same';
    if (filter === 'left') return it.status === 'left-only';
    if (filter === 'right') return it.status === 'right-only';
    return true;
  });

  const rowBadgeColor = (status: string) => {
    if (status === 'different' || status === 'type-mismatch') return 'var(--red)';
    if (status === 'left-only') return 'var(--accent-text)';
    if (status === 'right-only') return 'var(--orange)';
    return 'var(--text-secondary)';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg-editor)' }}>
      {/* Beyond Compare Top Mode Bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', background: 'var(--bg-toolbar)', borderBottom: '1px solid var(--border)', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 700, fontSize: 12.5 }}>Beyond Compare Suite</span>
          <div className="segmented">
            <button className={`seg-btn ${mode === 'folder' ? 'active' : ''}`} onClick={() => setMode('folder')}>
              <FolderSync size={13} /> Folder Compare
            </button>
            <button className={`seg-btn ${mode === 'text' ? 'active' : ''}`} onClick={() => setMode('text')}>
              <FileDiff size={13} /> Text &amp; Merge
            </button>
            <button className={`seg-btn ${mode === 'hex' ? 'active' : ''}`} onClick={() => setMode('hex')}>
              <Binary size={13} /> Binary / Hex
            </button>
          </div>
        </div>
        {syncLog && <span style={{ fontSize: 11, color: 'var(--cyan)', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 420, whiteSpace: 'nowrap' }}>{syncLog}</span>}
      </div>

      {/* MODE 1: FOLDER COMPARE */}
      {mode === 'folder' && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: 8, background: 'var(--bg-panel)', borderBottom: '1px solid var(--border)', alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: 4, flex: '1 1 200px', minWidth: 0 }}>
              <input className="input mono" style={{ flex: 1, minWidth: 0 }} placeholder="Left folder path..." value={leftDir} onChange={(e) => setLeftDir(e.target.value)} />
              <button className="btn btn-sm" onClick={() => pickFolder(setLeftDir)}><FolderOpen size={13} /></button>
            </div>
            <div style={{ display: 'flex', gap: 4, flex: '1 1 200px', minWidth: 0 }}>
              <input className="input mono" style={{ flex: 1, minWidth: 0 }} placeholder="Right folder path..." value={rightDir} onChange={(e) => setRightDir(e.target.value)} />
              <button className="btn btn-sm" onClick={() => pickFolder(setRightDir)}><FolderOpen size={13} /></button>
            </div>
            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
              <select className="select" value={cmpMethod} onChange={(e) => setCmpMethod(e.target.value as any)}>
                <option value="sha256">SHA-256 Content</option>
                <option value="crc32">CRC32 Fast</option>
                <option value="quick">Size + Timestamp</option>
              </select>
              <button className="btn btn-primary" disabled={loading} onClick={runFolderCompare}>
                <RefreshCw size={13} /> {loading ? 'Comparing...' : 'Compare'}
              </button>
            </div>
          </div>

          {/* Filter & Sync Toolbar */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', gap: 6 }}>
            <div className="segmented">
              <button className={`seg-btn ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
                All <span className="pill">{folderResult?.totalItems || 0}</span>
              </button>
              <button className={`seg-btn ${filter === 'diff' ? 'active' : ''}`} onClick={() => setFilter('diff')}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--red)' }} />
                Diffs <span className="pill">{(folderResult?.diffCount || 0) + (folderResult?.leftOnly || 0) + (folderResult?.rightOnly || 0)}</span>
              </button>
              <button className={`seg-btn ${filter === 'same' ? 'active' : ''}`} onClick={() => setFilter('same')}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--green-bright)' }} />
                Same <span className="pill">{folderResult?.sameCount || 0}</span>
              </button>
              <button className={`seg-btn ${filter === 'left' ? 'active' : ''}`} onClick={() => setFilter('left')}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent-text)' }} />
                Left Only <span className="pill">{folderResult?.leftOnly || 0}</span>
              </button>
              <button className={`seg-btn ${filter === 'right' ? 'active' : ''}`} onClick={() => setFilter('right')}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--orange)' }} />
                Right Only <span className="pill">{folderResult?.rightOnly || 0}</span>
              </button>
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              <button className="btn btn-sm" disabled={!folderResult} onClick={() => runSync('left-to-right', false)}>Copy L <ArrowRight size={12} /> R</button>
              <button className="btn btn-sm" disabled={!folderResult} onClick={() => runSync('right-to-left', false)}>Copy L <ArrowLeft size={12} /> R</button>
              <button className="btn btn-sm" disabled={!folderResult} onClick={() => runSync('mirror-l2r', true)}>Preview Mirror L→R</button>
              <button className="btn btn-sm" disabled={!folderResult} onClick={() => runSync('mirror-l2r', false)}>Mirror L→R</button>
              <button className="btn btn-danger btn-sm" disabled={!selectedRels.size} onClick={() => runSync('delete-right', false)}><Trash2 size={12} /> Del Right</button>
            </div>
          </div>

          <div style={{ flex: 1, overflow: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 28 }}></th>
                  <th>Left Side ({leftDir})</th>
                  <th style={{ width: 85 }}>Left Size</th>
                  <th style={{ width: 92, textAlign: 'center' }}>Status</th>
                  <th style={{ width: 85 }}>Right Size</th>
                  <th>Right Side ({rightDir})</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((it: any) => (
                  <tr
                    key={it.relPath}
                    style={{ cursor: 'pointer', color: rowBadgeColor(it.status) }}
                    onDoubleClick={async () => {
                      if (!it.isDir) {
                        if (it.leftPath) { setLeftFile(it.leftPath); await loadTextFile(it.leftPath, 'left'); } else setLeftText('');
                        if (it.rightPath) { setRightFile(it.rightPath); await loadTextFile(it.rightPath, 'right'); } else setRightText('');
                        setMode('text');
                      }
                    }}
                  >
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedRels.has(it.relPath)}
                        onChange={(e) => {
                          const next = new Set(selectedRels);
                          if (e.target.checked) next.add(it.relPath);
                          else next.delete(it.relPath);
                          setSelectedRels(next);
                        }}
                      />
                    </td>
                    <td>{it.leftExists ? (it.isDir ? `📁 ${it.relPath}` : it.relPath) : '—'}</td>
                    <td>{it.leftExists && !it.isDir ? `${it.leftSize} B` : ''}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700 }}>{it.status}</td>
                    <td>{it.rightExists && !it.isDir ? `${it.rightSize} B` : ''}</td>
                    <td>{it.rightExists ? (it.isDir ? `📁 ${it.relPath}` : it.relPath) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!folderResult && (
              <div style={{ padding: '44px 24px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, color: 'var(--text-secondary)' }}>
                <div className="welcome-icon-well" style={{ width: 42, height: 42, borderRadius: 11, background: 'rgba(79, 192, 207, 0.1)', borderColor: 'rgba(79, 192, 207, 0.25)' }}>
                  <FolderSync size={20} color="var(--cyan)" />
                </div>
                <div style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--text-primary)' }}>Folder Compare &amp; Sync Ready</div>
                <div style={{ fontSize: 12, maxWidth: 420, textAlign: 'center', lineHeight: 1.55 }}>
                  Choose Left and Right directories above and click <b>Compare</b>. Double-click any file row to jump straight into side-by-side Text or Hex inspection.
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODE 2: TEXT & MERGE COMPARE */}
      {mode === 'text' && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 6, background: 'var(--bg-panel)', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
            <input className="input mono" style={{ flex: 1, minWidth: 160 }} placeholder="Left file path (or paste text below)..." value={leftFile} onChange={(e) => setLeftFile(e.target.value)} />
            <button className="btn btn-sm" onClick={() => pickFile('left', 'text')}><FolderOpen size={12} /> Open L</button>
            <button className="btn btn-sm" disabled={!leftFile} onClick={() => api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path: leftFile, content: leftText }) }).then(() => setSyncLog('Saved Left'))}><Save size={12} /> Save L</button>

            <input className="input mono" style={{ flex: 1, minWidth: 160 }} placeholder="Right file path (or paste text below)..." value={rightFile} onChange={(e) => setRightFile(e.target.value)} />
            <button className="btn btn-sm" onClick={() => pickFile('right', 'text')}><FolderOpen size={12} /> Open R</button>
            <button className="btn btn-sm" disabled={!rightFile} onClick={() => api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path: rightFile, content: rightText }) }).then(() => setSyncLog('Saved Right'))}><Save size={12} /> Save R</button>

            <label style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={ignoreWS} onChange={(e) => setIgnoreWS(e.target.checked)} /> Ignore WS
            </label>
            <label style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={ignoreCase} onChange={(e) => setIgnoreCase(e.target.checked)} /> Ignore Case
            </label>
            <button className="btn btn-sm" onClick={() => { const t = leftText; setLeftText(rightText); setRightText(t); const f = leftFile; setLeftFile(rightFile); setRightFile(f); }} title="Swap Left & Right">⇄ Swap</button>
            <button className="btn btn-sm" onClick={async () => { try { setLeftText(await navigator.clipboard.readText()); setSyncLog('Pasted clipboard to Left'); } catch {} }}>Paste L</button>
            <button className="btn btn-sm" onClick={async () => { try { setRightText(await navigator.clipboard.readText()); setSyncLog('Pasted clipboard to Right'); } catch {} }}>Paste R</button>
            <button className="btn btn-sm" onClick={formatBothJSON}><Sparkles size={12} /> Format JSON</button>
            <button className="btn btn-primary btn-sm" onClick={computeTextBlocks}>Chunk Merge Tools</button>
          </div>

          <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <MonacoDiffView
                original={leftText}
                modified={rightText}
                theme={theme}
                fontSize={fontSize}
                readOnly={false}
                ignoreTrimWhitespace={ignoreWS}
                onModifiedChange={setRightText}
              />
            </div>
            {showChunkTools && (
              <div style={{ width: 280, borderLeft: '1px solid var(--border)', background: 'var(--bg-panel)', display: 'flex', flexDirection: 'column' }}>
                <div className="panel-header">
                  <span>Diff Chunks ({textBlocks.filter((b) => b.type !== 'equal').length})</span>
                  <button className="btn btn-ghost btn-sm" onClick={() => setShowChunkTools(false)}>✕</button>
                </div>
                <div className="panel-body" style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {textBlocks.filter((b) => b.type !== 'equal').map((b) => (
                    <div key={b.id} style={{ border: '1px solid var(--border-strong)', borderRadius: 6, padding: 6, background: 'var(--bg-panel-alt)' }}>
                      <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                        Chunk #{b.id} ({b.type}) · L{b.leftStart} ↔ R{b.rightStart}
                      </div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => applyBlock(b.id, 'l2r')}>Copy L → R</button>
                        <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => applyBlock(b.id, 'r2l')}>Copy R → L</button>
                      </div>
                    </div>
                  ))}
                  {textBlocks.filter((b) => b.type !== 'equal').length === 0 && (
                    <div style={{ color: 'var(--green-bright)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Check size={14} /> Contents are identical!
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODE 3: BINARY / HEX COMPARE */}
      {mode === 'hex' && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, padding: 8, background: 'var(--bg-panel)', borderBottom: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', gap: 4 }}>
              <input className="input mono" style={{ flex: 1 }} placeholder="Left binary file..." value={hexLeft} onChange={(e) => setHexLeft(e.target.value)} />
              <button className="btn btn-sm" onClick={() => pickFile('left', 'hex')}><FolderOpen size={12} /></button>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <input className="input mono" style={{ flex: 1 }} placeholder="Right binary file..." value={hexRight} onChange={(e) => setHexRight(e.target.value)} />
              <button className="btn btn-sm" onClick={() => pickFile('right', 'hex')}><FolderOpen size={12} /></button>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="btn btn-primary btn-sm" onClick={() => runHexCompare(0)}>Compare Hex</button>
              <button className="btn btn-sm" disabled={hexOffset <= 0} onClick={() => runHexCompare(Math.max(0, hexOffset - 1024))}>Prev 1KB</button>
              <button className="btn btn-sm" disabled={!hexResult} onClick={() => runHexCompare(hexOffset + 1024)}>Next 1KB</button>
            </div>
          </div>
          {hexResult && (
            <div style={{ padding: '4px 10px', fontSize: 11.5, background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', gap: 16 }}>
              <span>Left: <b>{hexResult.leftSize}</b> bytes</span>
              <span>Right: <b>{hexResult.rightSize}</b> bytes</span>
              <span>Page Offset: <b>0x{hexResult.offset.toString(16).padStart(8, '0')}</b></span>
              <span style={{ color: hexResult.totalDiffs ? 'var(--red)' : 'var(--green-bright)' }}>
                {hexResult.totalDiffs ? `${hexResult.totalDiffs} differing byte(s) on this page` : 'Page bytes identical'}
              </span>
            </div>
          )}
          <div style={{ flex: 1, overflow: 'auto', padding: 8 }} className="mono">
            {hexResult?.rows?.map((r: any) => (
              <div key={r.offset} style={{ display: 'grid', gridTemplateColumns: '88px 1fr 140px 1fr 140px', gap: 8, fontSize: 11.5, lineHeight: '19px', background: r.hasDiff ? 'rgba(247,84,100,0.08)' : undefined }}>
                <span style={{ color: 'var(--text-muted)' }}>0x{r.offset.toString(16).padStart(8, '0')}</span>
                <div>
                  {r.leftBytes.map((b: number, i: number) => (
                    <span key={i} style={{ marginRight: 4, color: r.diffMask[i] ? 'var(--red)' : 'var(--text-primary)', fontWeight: r.diffMask[i] ? 700 : 400 }}>
                      {b < 0 ? '--' : b.toString(16).padStart(2, '0')}
                    </span>
                  ))}
                </div>
                <span style={{ color: 'var(--cyan)' }}>{r.leftAscii}</span>
                <div>
                  {r.rightBytes.map((b: number, i: number) => (
                    <span key={i} style={{ marginRight: 4, color: r.diffMask[i] ? 'var(--red)' : 'var(--text-primary)', fontWeight: r.diffMask[i] ? 700 : 400 }}>
                      {b < 0 ? '--' : b.toString(16).padStart(2, '0')}
                    </span>
                  ))}
                </div>
                <span style={{ color: 'var(--cyan)' }}>{r.rightAscii}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
