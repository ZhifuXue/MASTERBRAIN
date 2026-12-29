import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy, Download, FileCode2, FileDiff, GitBranch, GitMerge, Globe,
  Plus, RefreshCw, Save, Terminal, Trash2, Upload, X,
} from 'lucide-react';
import { api } from '../../api/client';
import { GitCommitFile, GitCommitInfo, GitOpResult, GitRepoSummary } from '../../types';
import { MonacoDiffView } from '../editor/CodeEditor';

interface RemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

interface RevisionDiffReport {
  ref: string;
  path: string;
  isDir: boolean;
  changedFiles?: GitCommitFile[];
  fileDiff?: {
    path: string;
    original: string;
    modified: string;
    unified: string;
  };
}

function guessLanguage(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    java: 'java', kt: 'kotlin', py: 'python', go: 'go', rs: 'rust', json: 'json',
    xml: 'xml', html: 'html', css: 'css', sql: 'sql', md: 'markdown',
    yaml: 'yaml', yml: 'yaml', sh: 'shell',
  };
  return map[ext] || 'plaintext';
}

/* ==================== 1. MANAGE REMOTES MODAL ==================== */
interface GitRemotesModalProps {
  open: boolean;
  repoRoot?: string;
  onClose: () => void;
  onRefreshGit: () => Promise<void> | void;
  onFetch?: () => Promise<void> | void;
}

export const GitRemotesModal: React.FC<GitRemotesModalProps> = ({
  open, repoRoot = '', onClose, onRefreshGit, onFetch,
}) => {
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [editingName, setEditingName] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [isErr, setIsErr] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const qs = repoRoot ? `?repo=${encodeURIComponent(repoRoot)}` : '';
      const list = await api<RemoteInfo[]>(`/api/git/remotes${qs}`);
      setRemotes(list || []);
    } catch (e: any) {
      setIsErr(true);
      setMsg(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setName('');
    setUrl('');
    setEditingName(null);
    setMsg('');
    setIsErr(false);
    load();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, repoRoot]);

  if (!open) return null;

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    if (!cleanName || !cleanUrl) {
      setIsErr(true);
      setMsg('请填写 Remote 名称和 URL');
      return;
    }
    setBusy(true);
    setMsg('');
    setIsErr(false);
    try {
      if (editingName) {
        if (editingName !== cleanName) {
          await api('/api/git/remotes', {
            method: 'POST',
            body: JSON.stringify({ op: 'rename', name: editingName, newName: cleanName, repo: repoRoot }),
          });
        }
        await api('/api/git/remotes', {
          method: 'POST',
          body: JSON.stringify({ op: 'set-url', name: cleanName, url: cleanUrl, repo: repoRoot }),
        });
        setMsg(`已更新远端 ${cleanName}`);
      } else {
        await api('/api/git/remotes', {
          method: 'POST',
          body: JSON.stringify({ op: 'add', name: cleanName, url: cleanUrl, repo: repoRoot }),
        });
        setMsg(`已添加远端 ${cleanName}`);
      }
      setName('');
      setUrl('');
      setEditingName(null);
      await load();
      await onRefreshGit();
    } catch (e: any) {
      setIsErr(true);
      setMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (rName: string) => {
    setBusy(true);
    setMsg('');
    setIsErr(false);
    try {
      await api('/api/git/remotes', {
        method: 'POST',
        body: JSON.stringify({ op: 'remove', name: rName, repo: repoRoot }),
      });
      if (editingName === rName) {
        setEditingName(null);
        setName('');
        setUrl('');
      }
      setMsg(`已移除远端 ${rName}`);
      await load();
      await onRefreshGit();
    } catch (e: any) {
      setIsErr(true);
      setMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="git-remotes-modal"
        style={{ width: 640, maxWidth: '92vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Globe size={14} color="var(--cyan)" />
            <span style={{ fontWeight: 600, fontSize: 13 }}>Manage Git Remotes</span>
            {repoRoot && (
              <span className="pill" style={{ fontSize: 10.5 }}>
                {repoRoot.split(/[\\/]/).pop()}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {onFetch && (
              <button className="btn btn-sm" onClick={() => onFetch()} disabled={busy}>
                <RefreshCw size={12} /> Fetch
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>

        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden' }}>
            {loading ? (
              <div style={{ padding: 16, fontSize: 12, color: 'var(--text-muted)' }}>加载中...</div>
            ) : remotes.length === 0 ? (
              <div style={{ padding: 16, fontSize: 12, color: 'var(--text-muted)' }}>当前仓库尚未配置任何远端 (Remote)。</div>
            ) : remotes.map((r) => (
              <div
                key={r.name}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '110px 1fr auto',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 12px',
                  borderBottom: '1px solid var(--border)',
                }}
              >
                <span className="mono" style={{ fontWeight: 600, fontSize: 12, color: 'var(--accent-text)' }}>{r.name}</span>
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.fetchUrl}>
                  {r.fetchUrl}
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setEditingName(r.name);
                      setName(r.name);
                      setUrl(r.fetchUrl);
                    }}
                  >
                    编辑
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ color: 'var(--red)' }}
                    disabled={busy}
                    onClick={() => handleRemove(r.name)}
                    title="移除"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '130px 1fr auto', gap: 8, alignItems: 'center' }}>
            <input
              className="input"
              data-testid="git-remote-name-input"
              placeholder="origin"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className="input mono"
              data-testid="git-remote-url-input"
              placeholder="https://github.com/org/repo.git"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); }}
            />
            <button
              className="btn btn-primary btn-sm"
              data-testid="git-remote-save-btn"
              disabled={busy}
              onClick={handleSave}
            >
              <Plus size={12} /> {editingName ? '保存修改' : '添加远端'}
            </button>
          </div>

          {msg && (
            <div style={{ fontSize: 11.5, color: isErr ? 'var(--red)' : 'var(--green-bright)' }}>{msg}</div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 2. COMPARE WITH REVISION MODAL ==================== */
interface GitCompareRevisionModalProps {
  open: boolean;
  repoRoot?: string;
  targetPath: string;
  isDir: boolean;
  theme: string;
  fontSize: number;
  onClose: () => void;
  onOpenFileDiffTab?: (
    title: string, orig: string, mod: string, origTitle: string, modTitle: string, language?: string,
  ) => void;
}

export const GitCompareRevisionModal: React.FC<GitCompareRevisionModalProps> = ({
  open, repoRoot = '', targetPath, isDir, theme, fontSize, onClose, onOpenFileDiffTab,
}) => {
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);
  const [selectedHash, setSelectedHash] = useState('');
  const [report, setReport] = useState<RevisionDiffReport | null>(null);
  const [selectedFile, setSelectedFile] = useState('');
  const [dirFileDiff, setDirFileDiff] = useState<{ original: string; modified: string } | null>(null);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [error, setError] = useState('');

  const loadDiff = async (ref: string) => {
    setSelectedHash(ref);
    setLoadingDiff(true);
    setError('');
    setSelectedFile('');
    setDirFileDiff(null);
    try {
      const params = new URLSearchParams({ ref, path: targetPath || '' });
      if (repoRoot) params.set('repo', repoRoot);
      const rep = await api<RevisionDiffReport>(`/api/git/compare-revision?${params.toString()}`);
      setReport(rep);
      if (rep.isDir && rep.changedFiles && rep.changedFiles.length > 0) {
        selectDirFile(ref, rep.changedFiles[0].path);
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoadingDiff(false);
    }
  };

  const selectDirFile = async (ref: string, filePath: string) => {
    setSelectedFile(filePath);
    try {
      const params = new URLSearchParams({ ref, path: filePath });
      if (repoRoot) params.set('repo', repoRoot);
      const rep = await api<RevisionDiffReport>(`/api/git/compare-revision?${params.toString()}`);
      if (rep.fileDiff) {
        setDirFileDiff({ original: rep.fileDiff.original || '', modified: rep.fileDiff.modified || '' });
      } else {
        setDirFileDiff(null);
      }
    } catch {
      setDirFileDiff(null);
    }
  };

  useEffect(() => {
    if (!open) return;
    setCommits([]);
    setReport(null);
    setSelectedHash('');
    setSelectedFile('');
    setDirFileDiff(null);
    setError('');
    setLoadingCommits(true);
    const params = new URLSearchParams({ limit: '50' });
    if (targetPath && targetPath !== '.') params.set('file', targetPath);
    if (repoRoot) params.set('repo', repoRoot);
    api<GitCommitInfo[]>(`/api/git/log?${params.toString()}`)
      .then((list) => {
        const arr = list || [];
        setCommits(arr);
        if (arr.length > 0) loadDiff(arr[0].hash);
      })
      .catch((e: any) => setError(e?.message || String(e)))
      .finally(() => setLoadingCommits(false));

    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, repoRoot, targetPath]);

  if (!open) return null;

  const activeDiff = report?.isDir ? dirFileDiff : report?.fileDiff;
  const activeFilePath = report?.isDir ? selectedFile : (report?.path || targetPath);
  const shortRef = selectedHash ? selectedHash.slice(0, 7) : '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="git-compare-revision-modal"
        style={{ width: '92vw', maxWidth: 1320, height: '84vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FileDiff size={14} color="var(--accent-text)" />
            <span style={{ fontWeight: 600, fontSize: 13 }}>Compare with Revision</span>
            <span className="pill pill-blue mono" style={{ fontSize: 11 }}>{targetPath || '.'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {activeDiff && activeFilePath && onOpenFileDiffTab && (
              <button
                className="btn btn-sm"
                onClick={() => {
                  onOpenFileDiffTab(
                    `${activeFilePath.split('/').pop()} (${shortRef} ↔ Local)`,
                    activeDiff.original || '',
                    activeDiff.modified || '',
                    `${shortRef}: ${activeFilePath}`,
                    `Working Tree: ${activeFilePath}`,
                    guessLanguage(activeFilePath),
                  );
                  onClose();
                }}
              >
                Open in Diff Tab
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: isDir || report?.isDir ? '290px 250px 1fr' : '300px 1fr' }}>
          {/* Commit List */}
          <div style={{ overflow: 'auto', borderRight: '1px solid var(--border)', padding: 6 }}>
            {loadingCommits ? (
              <div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted)' }}>加载提交历史...</div>
            ) : commits.length === 0 ? (
              <div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted)' }}>暂无历史提交记录。</div>
            ) : commits.map((c) => (
              <div
                key={c.hash}
                className={`tree-row ${selectedHash === c.hash ? 'selected' : ''}`}
                style={{ flexDirection: 'column', alignItems: 'flex-start', height: 'auto', padding: '6px 8px', gap: 2 }}
                onClick={() => loadDiff(c.hash)}
              >
                <div style={{ fontSize: 12, fontWeight: 500, width: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.subject}
                </div>
                <div style={{ display: 'flex', gap: 8, fontSize: 10.5, color: 'var(--text-muted)', width: '100%' }}>
                  <span className="mono" style={{ color: 'var(--cyan)' }}>{c.shortHash}</span>
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.author}</span>
                  <span>{c.relDate}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Changed files list for directories */}
          {(isDir || report?.isDir) && (
            <div style={{ overflow: 'auto', borderRight: '1px solid var(--border)', padding: 6 }}>
              {(report?.changedFiles || []).map((f) => (
                <div
                  key={f.path}
                  className={`tree-row ${selectedFile === f.path ? 'selected' : ''}`}
                  style={{ height: 28, padding: '0 8px', gap: 6 }}
                  onClick={() => selectDirFile(selectedHash, f.path)}
                >
                  <span
                    className={`pill ${f.status.startsWith('A') ? 'pill-green' : f.status.startsWith('D') ? 'pill-red' : 'pill-blue'}`}
                    style={{ width: 18, justifyContent: 'center' }}
                  >
                    {f.status[0]}
                  </span>
                  <span style={{ flex: 1, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis' }} title={f.path}>{f.path}</span>
                </div>
              ))}
              {!loadingDiff && report?.isDir && (report.changedFiles?.length || 0) === 0 && (
                <div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted)' }}>与所选版本完全一致。</div>
              )}
            </div>
          )}

          {/* Side-by-side Diff */}
          <div style={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            {error && <div style={{ padding: 14, fontSize: 12, color: 'var(--red)' }}>{error}</div>}
            {loadingDiff ? (
              <div style={{ padding: 24, fontSize: 12, color: 'var(--text-muted)' }}>正在对比版本差异...</div>
            ) : activeDiff && activeFilePath ? (
              <>
                <div style={{ padding: '4px 12px', fontSize: 11, background: 'var(--bg-panel-alt)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
                  <span className="mono">{shortRef}: {activeFilePath}</span>
                  <span className="mono" style={{ color: 'var(--text-muted)' }}>Working Tree: {activeFilePath}</span>
                </div>
                <div style={{ flex: 1, minHeight: 0 }}>
                  <MonacoDiffView
                    original={activeDiff.original || ''}
                    modified={activeDiff.modified || ''}
                    language={guessLanguage(activeFilePath)}
                    theme={theme}
                    fontSize={fontSize}
                    readOnly
                  />
                </div>
              </>
            ) : (
              <div style={{ padding: 24, fontSize: 12, color: 'var(--text-muted)' }}>选择左侧提交与文件即可查看并排差异。</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==================== 3. CREATE / APPLY PATCH MODAL ==================== */
interface GitPatchModalProps {
  open: boolean;
  mode: 'create' | 'apply';
  repoRoot?: string;
  targetPaths?: string[];
  onClose: () => void;
  onRefreshGit: () => Promise<void> | void;
  onOpenPatchFile?: (absPath: string) => void;
}

export const GitPatchModal: React.FC<GitPatchModalProps> = ({
  open, mode, repoRoot = '', targetPaths = [], onClose, onRefreshGit, onOpenPatchFile,
}) => {
  const [tab, setTab] = useState<'create' | 'apply'>(mode);
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [patchOut, setPatchOut] = useState('');
  const [savePath, setSavePath] = useState('changes.patch');
  const [savedPath, setSavedPath] = useState('');
  const [patchInput, setPatchInput] = useState('');
  const [patchFile, setPatchFile] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [isErr, setIsErr] = useState(false);

  const generatePatch = async (saveTo?: string) => {
    setBusy(true);
    setMsg('');
    setIsErr(false);
    try {
      const res = await api<{ patch: string; savedPath?: string }>('/api/git/patch', {
        method: 'POST',
        body: JSON.stringify({
          op: 'create',
          paths: targetPaths,
          includeUntracked,
          saveToPath: saveTo || '',
          repo: repoRoot,
        }),
      });
      setPatchOut(res.patch || '');
      if (res.savedPath) {
        setSavedPath(res.savedPath);
        setMsg(`已保存补丁: ${res.savedPath}`);
      } else if (!res.patch?.trim()) {
        setMsg('当前范围没有可导出的修改。');
      }
    } catch (e: any) {
      setIsErr(true);
      setMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setTab(mode);
    setMsg('');
    setIsErr(false);
    setSavedPath('');
    setPatchOut('');
    setPatchInput('');
    setPatchFile('');
    if (mode === 'create') {
      generatePatch();
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, mode, repoRoot]);

  if (!open) return null;

  const handleApply = async () => {
    setBusy(true);
    setMsg('');
    setIsErr(false);
    try {
      const res = await api<{ output: string }>('/api/git/patch', {
        method: 'POST',
        body: JSON.stringify({
          op: 'apply',
          patch: patchInput,
          patchFile: patchFile.trim(),
          repo: repoRoot,
        }),
      });
      await onRefreshGit();
      setMsg(res.output || 'Patch 应用成功！');
    } catch (e: any) {
      setIsErr(true);
      setMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="git-patch-modal"
        style={{ width: 760, maxWidth: '92vw', height: '74vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <FileCode2 size={14} color="var(--accent-text)" />
            <span style={{ fontWeight: 600, fontSize: 13 }}>Git Patch</span>
            <div className="segmented">
              <button className={`seg-btn ${tab === 'create' ? 'active' : ''}`} onClick={() => { setTab('create'); if (!patchOut) generatePatch(); }}>
                Create Patch
              </button>
              <button className={`seg-btn ${tab === 'apply' ? 'active' : ''}`} onClick={() => setTab('apply')}>
                Apply Patch
              </button>
            </div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
        </div>

        <div style={{ flex: 1, minHeight: 0, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tab === 'create' ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={includeUntracked}
                    onChange={(e) => setIncludeUntracked(e.target.checked)}
                  />
                  包含未跟踪文件
                </label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn btn-sm" onClick={() => generatePatch()} disabled={busy}>
                    <RefreshCw size={12} /> 重新生成
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={!patchOut}
                    onClick={() => {
                      navigator.clipboard?.writeText(patchOut).catch(() => {});
                      setIsErr(false);
                      setMsg('已复制到剪贴板');
                    }}
                  >
                    <Copy size={12} /> Copy
                  </button>
                </div>
              </div>
              <textarea
                className="textarea mono"
                data-testid="git-patch-output"
                readOnly
                value={patchOut}
                placeholder="生成的 unified diff patch 将显示在此处..."
                style={{ flex: 1, minHeight: 0, fontSize: 11.5 }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  className="input mono"
                  value={savePath}
                  onChange={(e) => setSavePath(e.target.value)}
                  placeholder="changes.patch"
                  style={{ flex: 1 }}
                />
                <button className="btn btn-primary btn-sm" disabled={busy || !patchOut} onClick={() => generatePatch(savePath)}>
                  <Save size={12} /> Save .patch
                </button>
                {savedPath && onOpenPatchFile && (
                  <button className="btn btn-sm" onClick={() => { onOpenPatchFile(savedPath); onClose(); }}>
                    Open in Editor
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  className="input mono"
                  placeholder="可选: 补丁文件路径 (如 changes.patch)"
                  value={patchFile}
                  onChange={(e) => setPatchFile(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  className="btn btn-primary btn-sm"
                  data-testid="git-patch-apply-btn"
                  disabled={busy || (!patchInput.trim() && !patchFile.trim())}
                  onClick={handleApply}
                >
                  <Upload size={12} /> Apply Patch
                </button>
              </div>
              <textarea
                className="textarea mono"
                data-testid="git-patch-input"
                value={patchInput}
                onChange={(e) => setPatchInput(e.target.value)}
                placeholder="粘贴 diff --git / unified patch 内容..."
                style={{ flex: 1, minHeight: 0, fontSize: 11.5 }}
              />
            </>
          )}
          {msg && (
            <div style={{ fontSize: 11.5, color: isErr ? 'var(--red)' : 'var(--green-bright)' }}>{msg}</div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 4. MERGE / REBASE BRANCH PICKER MODAL ==================== */
interface GitBranchOpModalProps {
  open: boolean;
  op: 'merge' | 'rebase';
  repoRoot?: string;
  onClose: () => void;
  onRefreshGit: () => Promise<void> | void;
  onOpenConflictResolver: (firstPath?: string) => void;
}

export const GitBranchOpModal: React.FC<GitBranchOpModalProps> = ({
  open, op, repoRoot = '', onClose, onRefreshGit, onOpenConflictResolver,
}) => {
  const [branches, setBranches] = useState<{ name: string; current?: boolean }[]>([]);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [isErr, setIsErr] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMsg('');
    setIsErr(false);
    const qs = repoRoot ? `?repo=${encodeURIComponent(repoRoot)}` : '';
    api<{ name: string; current?: boolean }[]>(`/api/git/branches${qs}`)
      .then((list) => {
        const others = (list || []).filter((b) => !b.current);
        setBranches(others);
        setTarget(others[0]?.name || '');
      })
      .catch((e: any) => {
        setIsErr(true);
        setMsg(e?.message || String(e));
      });
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, op, repoRoot]);

  if (!open) return null;

  const run = async () => {
    if (!target) return;
    setBusy(true);
    setMsg('');
    setIsErr(false);
    try {
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op, target, repo: repoRoot }),
      });
      await onRefreshGit();
      if (res.ok) {
        onClose();
      } else if (res.hasConflicts) {
        onClose();
        onOpenConflictResolver(res.conflictList?.[0]);
      } else {
        setIsErr(true);
        setMsg(res.errorMessage || res.output || `${op} 失败`);
      }
    } catch (e: any) {
      setIsErr(true);
      setMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="git-branch-op-modal"
        style={{ width: 460, maxWidth: '92vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {op === 'merge' ? <GitMerge size={14} color="var(--orange)" /> : <GitBranch size={14} color="var(--cyan)" />}
            <span style={{ fontWeight: 600, fontSize: 13 }}>
              {op === 'merge' ? 'Merge Branch into Current' : 'Rebase Current Branch onto'}
            </span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><X size={14} /></button>
        </div>

        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {branches.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>当前仓库没有其他分支可供操作。</div>
          ) : (
            <select
              className="select"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              {branches.map((b) => (
                <option key={b.name} value={b.name}>{b.name}</option>
              ))}
            </select>
          )}
          {msg && (
            <div style={{ fontSize: 11.5, color: isErr ? 'var(--red)' : 'var(--green-bright)' }}>{msg}</div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn btn-sm" onClick={onClose}>取消</button>
            <button className="btn btn-primary btn-sm" disabled={busy || !target} onClick={run}>
              <Download size={12} style={{ display: 'none' }} />
              {op === 'merge' ? 'Merge' : 'Rebase'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==================== 5. INTELLIJ PULL CHANGES MODAL (BRANCH + STRATEGY + MODIFY OPTIONS) ==================== */
interface GitPullBranchItem {
  name: string;
  fullName?: string;
  remote?: boolean;
  isRemote?: boolean;
  current?: boolean;
  upstream?: string;
  subject?: string;
  relDate?: string;
  date?: string;
}

const isRemoteBranchItem = (b: GitPullBranchItem): boolean =>
  Boolean(b.remote || b.isRemote || b.fullName?.startsWith('refs/remotes/'));

export interface GitPullCompleteMeta {
  repoRoot: string;
  repoName: string;
  currentBranch: string;
  remote: string;
  branch: string;
  strategy: 'merge' | 'rebase' | 'ff-only';
}

interface GitPullModalProps {
  open: boolean;
  repoRoot?: string;
  repos?: GitRepoSummary[];
  currentBranch?: string;
  currentUpstream?: string;
  onClose: () => void;
  onBeforeGitMutate?: () => Promise<void>;
  onAfterWorkingTreeChanged?: () => Promise<void>;
  onRefreshGit: () => Promise<void> | void;
  onOpenConflictResolver: (relPath?: string) => void;
  onCommandLogged?: (entry: { repoRoot: string; command: string; output: string; ok: boolean }) => void;
  onPullComplete?: (res: GitOpResult, meta: GitPullCompleteMeta) => void;
  onOpenGitConsole?: () => void;
}

export const GitPullModal: React.FC<GitPullModalProps> = ({
  open,
  repoRoot = '',
  repos = [],
  currentBranch = '',
  currentUpstream = '',
  onClose,
  onBeforeGitMutate,
  onAfterWorkingTreeChanged,
  onRefreshGit,
  onOpenConflictResolver,
  onCommandLogged,
  onPullComplete,
  onOpenGitConsole,
}) => {
  const [selectedRepo, setSelectedRepo] = useState(repoRoot || repos[0]?.root || '');
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [allBranches, setAllBranches] = useState<GitPullBranchItem[]>([]);
  const [remote, setRemote] = useState('');
  const [branch, setBranch] = useState('');
  const [customBranchMode, setCustomBranchMode] = useState(false);
  const [strategy, setStrategy] = useState<'merge' | 'rebase' | 'ff-only'>('merge');

  // IntelliJ "Modify options" flags
  const [autostash, setAutostash] = useState(false);
  const [prune, setPrune] = useState(false);
  const [noCommit, setNoCommit] = useState(false);
  const [noFF, setNoFF] = useState(false);
  const [squash, setSquash] = useState(false);
  const [tags, setTags] = useState(false);
  const [allowUnrelated, setAllowUnrelated] = useState(false);
  const [noVerify, setNoVerify] = useState(false);
  const [strategyOption, setStrategyOption] = useState<'' | 'ours' | 'theirs'>('');

  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setSelectedRepo(repoRoot || repos[0]?.root || '');
    setErrMsg('');
    setCustomBranchMode(false);
  }, [open, repoRoot]);

  const activeRepoMeta = useMemo(() => {
    return repos.find((r) => r.root === selectedRepo) || null;
  }, [repos, selectedRepo]);

  const effectiveLocalBranch = useMemo(() => {
    const cur = allBranches.find((b) => b.current && !isRemoteBranchItem(b));
    return cur?.name || activeRepoMeta?.branch || currentBranch || 'HEAD';
  }, [allBranches, activeRepoMeta, currentBranch]);

  const effectiveUpstream = useMemo(() => {
    const cur = allBranches.find((b) => b.current && !isRemoteBranchItem(b));
    return cur?.upstream || currentUpstream || '';
  }, [allBranches, currentUpstream]);

  const loadRepoRefs = async (targetRepo: string, preserveSelection = false) => {
    setLoading(true);
    setErrMsg('');
    try {
      const qs = targetRepo ? `?repo=${encodeURIComponent(targetRepo)}` : '';
      const [remList, brList] = await Promise.all([
        api<RemoteInfo[]>(`/api/git/remotes${qs}`).catch(() => []),
        api<GitPullBranchItem[]>(`/api/git/branches${qs}`).catch(() => []),
      ]);
      const rems = remList || [];
      const brs = brList || [];
      setRemotes(rems);
      setAllBranches(brs);

      const curLocal = brs.find((b) => b.current && !isRemoteBranchItem(b));
      const up = curLocal?.upstream || currentUpstream || '';
      const upParts = up.includes('/') ? [up.slice(0, up.indexOf('/')), up.slice(up.indexOf('/') + 1)] : ['', ''];

      let nextRemote = preserveSelection && remote && rems.some((r) => r.name === remote) ? remote : '';
      if (!nextRemote) {
        if (upParts[0] && rems.some((r) => r.name === upParts[0])) nextRemote = upParts[0];
        else if (rems.some((r) => r.name === 'origin')) nextRemote = 'origin';
        else if (rems.length > 0) nextRemote = rems[0].name;
      }
      setRemote(nextRemote);

      const matchingRemBranches = brs
        .filter((b) => isRemoteBranchItem(b) && (!nextRemote || b.name.startsWith(`${nextRemote}/`)))
        .map((b) => ({
          ...b,
          shortName: nextRemote && b.name.startsWith(`${nextRemote}/`) ? b.name.slice(nextRemote.length + 1) : b.name,
        }))
        .filter((b) => b.shortName && b.shortName !== 'HEAD' && !b.shortName.includes(' -> '));

      if (!preserveSelection || !branch || !matchingRemBranches.some((b) => b.shortName === branch)) {
        if (upParts[1] && matchingRemBranches.some((b) => b.shortName === upParts[1])) {
          setBranch(upParts[1]);
        } else if (curLocal?.name && matchingRemBranches.some((b) => b.shortName === curLocal.name)) {
          setBranch(curLocal.name);
        } else if (matchingRemBranches.length > 0) {
          setBranch(matchingRemBranches[0].shortName);
        } else {
          setBranch(upParts[1] || curLocal?.name || '');
        }
      }
    } catch (e: any) {
      setErrMsg(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    loadRepoRefs(selectedRepo, false);
  }, [open, selectedRepo]);

  const remoteBranches = useMemo(() => {
    return allBranches
      .filter((b) => {
        if (!isRemoteBranchItem(b)) return false;
        if (remote) return b.name.startsWith(`${remote}/`);
        return true;
      })
      .map((b) => {
        const shortName = remote && b.name.startsWith(`${remote}/`) ? b.name.slice(remote.length + 1) : b.name;
        return { ...b, shortName };
      })
      .filter((b) => b.shortName && b.shortName !== 'HEAD' && !b.shortName.includes(' -> '));
  }, [allBranches, remote]);

  const handleRemoteChange = (nextRem: string) => {
    setRemote(nextRem);
    const list = allBranches
      .filter((b) => isRemoteBranchItem(b) && b.name.startsWith(`${nextRem}/`))
      .map((b) => b.name.slice(nextRem.length + 1))
      .filter((n) => n && n !== 'HEAD' && !n.includes(' -> '));
    if (list.length > 0 && !list.includes(branch)) {
      const preferred = list.includes(effectiveLocalBranch) ? effectiveLocalBranch : list[0];
      setBranch(preferred);
    }
  };

  const handleQuickFetch = async () => {
    setFetching(true);
    setErrMsg('');
    try {
      const res = await api<GitOpResult>('/api/git/smart-op', {
        method: 'POST',
        body: JSON.stringify({ op: 'fetch', repo: selectedRepo }),
      });
      onCommandLogged?.({
        repoRoot: selectedRepo,
        command: res.command || 'git fetch --all --prune',
        output: res.output || res.summary || '',
        ok: Boolean(res.ok),
      });
      if (!res.ok) {
        setErrMsg(res.summary || res.errorMessage || 'Fetch failed');
      }
      await loadRepoRefs(selectedRepo, true);
    } catch (e: any) {
      setErrMsg(e?.message || String(e));
    } finally {
      setFetching(false);
    }
  };

  const effectiveNoCommit = strategy !== 'rebase' && noCommit;
  const effectiveNoFF = strategy === 'merge' && noFF && !squash;
  const effectiveSquash = strategy === 'merge' && squash;
  const effectiveAllowUnrelated = strategy !== 'rebase' && allowUnrelated;
  const effectiveNoVerify = strategy !== 'rebase' && noVerify;
  const effectiveStrategyOpt = strategy === 'merge' ? strategyOption : '';

  const cmdPreview = useMemo(() => {
    const parts: string[] = ['git', 'pull'];
    if (strategy === 'rebase') parts.push('--rebase');
    else if (strategy === 'ff-only') parts.push('--ff-only');
    else parts.push('--no-rebase');
    if (autostash) parts.push('--autostash');
    if (prune) parts.push('--prune');
    if (tags) parts.push('--tags');
    if (effectiveNoCommit) parts.push('--no-commit');
    if (effectiveNoFF) parts.push('--no-ff');
    if (effectiveSquash) parts.push('--squash');
    if (effectiveAllowUnrelated) parts.push('--allow-unrelated-histories');
    if (effectiveNoVerify) parts.push('--no-verify');
    if (effectiveStrategyOpt) parts.push('-X', effectiveStrategyOpt);
    const cleanRem = remote.trim();
    const cleanBr = branch.trim();
    if (cleanRem) {
      parts.push(cleanRem);
      if (cleanBr) parts.push(cleanBr);
    } else if (cleanBr) {
      parts.push('origin', cleanBr);
    }
    return parts.join(' ');
  }, [
    strategy, autostash, prune, tags, effectiveNoCommit, effectiveNoFF,
    effectiveSquash, effectiveAllowUnrelated, effectiveNoVerify, effectiveStrategyOpt,
    remote, branch,
  ]);

  const activeFlagCount = [
    autostash, prune, tags, effectiveNoCommit, effectiveNoFF,
    effectiveSquash, effectiveAllowUnrelated, effectiveNoVerify, Boolean(effectiveStrategyOpt),
  ].filter(Boolean).length;

  const resetOptions = () => {
    setAutostash(false);
    setPrune(false);
    setNoCommit(false);
    setNoFF(false);
    setSquash(false);
    setTags(false);
    setAllowUnrelated(false);
    setNoVerify(false);
    setStrategyOption('');
  };

  const handleSubmit = async () => {
    if (busy) return;
    setBusy(true);
    setErrMsg('');
    try {
      await onBeforeGitMutate?.();
      const res = await api<GitOpResult>('/api/git/pull', {
        method: 'POST',
        body: JSON.stringify({
          repo: selectedRepo,
          remote: remote.trim(),
          branch: branch.trim(),
          strategy,
          autostash,
          prune,
          tags,
          noCommit: effectiveNoCommit,
          noFF: effectiveNoFF,
          squash: effectiveSquash,
          allowUnrelatedHistories: effectiveAllowUnrelated,
          noVerify: effectiveNoVerify,
          strategyOption: effectiveStrategyOpt,
        }),
      });
      await onAfterWorkingTreeChanged?.();
      await onRefreshGit();

      const repoName = activeRepoMeta?.name || (selectedRepo ? selectedRepo.split(/[\\/]/).pop() || 'repo' : 'repo');
      onCommandLogged?.({
        repoRoot: selectedRepo,
        command: res.command || cmdPreview,
        output: res.output || res.errorMessage || '',
        ok: Boolean(res.ok),
      });

      const meta: GitPullCompleteMeta = {
        repoRoot: selectedRepo,
        repoName,
        currentBranch: effectiveLocalBranch,
        remote: remote.trim() || 'origin',
        branch: branch.trim() || effectiveLocalBranch,
        strategy,
      };

      if (res.ok) {
        onClose();
        onPullComplete?.(res, meta);
      } else if (res.hasConflicts) {
        onClose();
        onPullComplete?.(res, meta);
        onOpenConflictResolver(res.conflictList?.[0]);
      } else {
        setErrMsg(res.summary || res.errorMessage || 'Git pull failed');
      }
    } catch (e: any) {
      setErrMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleSubmit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, selectedRepo, remote, branch, strategy, autostash, prune, tags, noCommit, noFF, squash, allowUnrelated, noVerify, strategyOption]);

  if (!open) return null;

  const isRebase = strategy === 'rebase';
  const isFFOnly = strategy === 'ff-only';

  const optionItems: Array<{
    id: string;
    testId: string;
    flag: string;
    desc: string;
    checked: boolean;
    disabled: boolean;
    onChange: (v: boolean) => void;
  }> = [
    {
      id: 'autostash',
      testId: 'git-pull-opt-autostash',
      flag: '--autostash',
      desc: '拉取前自动暂存本地改动，完成后自动恢复',
      checked: autostash,
      disabled: false,
      onChange: setAutostash,
    },
    {
      id: 'prune',
      testId: 'git-pull-opt-prune',
      flag: '--prune',
      desc: '清理远端已删除的过时追踪分支',
      checked: prune,
      disabled: false,
      onChange: setPrune,
    },
    {
      id: 'no-commit',
      testId: 'git-pull-opt-no-commit',
      flag: '--no-commit',
      desc: '拉取并合并到工作区，但不自动生成提交',
      checked: effectiveNoCommit,
      disabled: isRebase,
      onChange: setNoCommit,
    },
    {
      id: 'no-ff',
      testId: 'git-pull-opt-no-ff',
      flag: '--no-ff',
      desc: '即使可快进也始终生成 Merge Commit',
      checked: effectiveNoFF,
      disabled: isRebase || isFFOnly || squash,
      onChange: setNoFF,
    },
    {
      id: 'squash',
      testId: 'git-pull-opt-squash',
      flag: '--squash',
      desc: '将远端改动压缩为单次暂存修改（不提交）',
      checked: effectiveSquash,
      disabled: isRebase || isFFOnly,
      onChange: (v) => {
        setSquash(v);
        if (v) setNoFF(false);
      },
    },
    {
      id: 'tags',
      testId: 'git-pull-opt-tags',
      flag: '--tags',
      desc: '同步拉取远端仓库的所有标签 (Tags)',
      checked: tags,
      disabled: false,
      onChange: setTags,
    },
    {
      id: 'unrelated',
      testId: 'git-pull-opt-unrelated',
      flag: '--allow-unrelated-histories',
      desc: '允许合并无共同祖先的两个分支历史',
      checked: effectiveAllowUnrelated,
      disabled: isRebase,
      onChange: setAllowUnrelated,
    },
    {
      id: 'no-verify',
      testId: 'git-pull-opt-no-verify',
      flag: '--no-verify',
      desc: '跳过 pre-merge-commit / commit-msg 钩子',
      checked: effectiveNoVerify,
      disabled: isRebase,
      onChange: setNoVerify,
    },
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="git-pull-modal"
        style={{ width: 600, maxWidth: '94vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Download size={14} color="var(--accent-text)" />
            <span style={{ fontWeight: 600, fontSize: 13 }}>Pull Changes</span>
            <span className="pill pill-blue" style={{ fontSize: 10.5 }}>
              into {effectiveLocalBranch}
            </span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose} title="Close (Esc)">
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 13 }}>
          {/* Multi-repo selector */}
          {repos.length > 1 && (
            <div style={{ display: 'grid', gridTemplateColumns: '88px 1fr', alignItems: 'center', gap: 10 }}>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500 }}>Repository</label>
              <select
                className="select"
                data-testid="git-pull-repo-select"
                value={selectedRepo}
                onChange={(e) => setSelectedRepo(e.target.value)}
              >
                {repos.map((r) => (
                  <option key={r.root} value={r.root}>
                    {r.relPath === '.' ? r.name : r.relPath} ({r.branch})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Remote selector + Quick Fetch */}
          <div style={{ display: 'grid', gridTemplateColumns: '88px 1fr auto', alignItems: 'center', gap: 8 }}>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500 }}>Remote</label>
            <select
              className="select"
              data-testid="git-pull-remote-select"
              value={remote}
              disabled={loading}
              onChange={(e) => handleRemoteChange(e.target.value)}
            >
              {remotes.length === 0 && <option value="">(无已配置 Remote)</option>}
              {remotes.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name} — {r.fetchUrl}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="git-pull-fetch-btn"
              disabled={fetching || loading || remotes.length === 0}
              onClick={handleQuickFetch}
              title="从远端同步最新分支列表 (git fetch --all --prune)"
            >
              <RefreshCw size={12} className={fetching ? 'spin' : ''} />
              Fetch
            </button>
          </div>

          {/* Branch selector + Custom input toggle */}
          <div style={{ display: 'grid', gridTemplateColumns: '88px 1fr auto', alignItems: 'center', gap: 8 }}>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500 }}>
              {isRebase ? 'Rebase onto' : 'Branch'}
            </label>
            {customBranchMode || remoteBranches.length === 0 ? (
              <input
                className="input mono"
                data-testid="git-pull-custom-branch-input"
                placeholder={effectiveUpstream ? effectiveUpstream.replace(/^[^/]+\//, '') : '输入远端分支名（留空则拉取默认上游）'}
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
              />
            ) : (
              <select
                className="select mono"
                data-testid="git-pull-branch-select"
                value={branch}
                disabled={loading}
                onChange={(e) => setBranch(e.target.value)}
              >
                {remoteBranches.map((b) => (
                  <option key={b.name} value={b.shortName}>
                    {b.name}{b.subject ? `  ·  ${b.subject.slice(0, 44)}` : ''}
                  </option>
                ))}
              </select>
            )}
            {remoteBranches.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ fontSize: 11, color: 'var(--text-secondary)' }}
                onClick={() => setCustomBranchMode((v) => !v)}
                title={customBranchMode ? '切换回远端分支下拉列表' : '手动输入未 fetch 的远端分支名'}
              >
                {customBranchMode ? '选列表' : '手动输入'}
              </button>
            )}
          </div>

          {/* Integration Strategy (Merge / Rebase / Fast-Forward Only) */}
          <div style={{ display: 'grid', gridTemplateColumns: '88px 1fr', alignItems: 'center', gap: 8 }}>
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500 }}>Strategy</label>
            <div className="segmented" style={{ width: 'fit-content' }}>
              <button
                type="button"
                data-testid="git-pull-strategy-merge"
                className={`seg-btn ${strategy === 'merge' ? 'active' : ''}`}
                onClick={() => setStrategy('merge')}
              >
                <GitMerge size={12} /> Merge
              </button>
              <button
                type="button"
                data-testid="git-pull-strategy-rebase"
                className={`seg-btn ${strategy === 'rebase' ? 'active' : ''}`}
                onClick={() => setStrategy('rebase')}
              >
                <GitBranch size={12} /> Rebase (--rebase)
              </button>
              <button
                type="button"
                data-testid="git-pull-strategy-ff-only"
                className={`seg-btn ${strategy === 'ff-only' ? 'active' : ''}`}
                onClick={() => setStrategy('ff-only')}
              >
                Fast-Forward Only
              </button>
            </div>
          </div>

          {/* IntelliJ "Modify options" panel */}
          <div
            data-testid="git-pull-options-panel"
            style={{
              border: '1px solid var(--border)',
              borderRadius: 8,
              background: 'var(--bg-panel-alt)',
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>Modify options</span>
                {activeFlagCount > 0 && (
                  <span className="pill pill-blue" style={{ fontSize: 10 }}>{activeFlagCount} selected</span>
                )}
              </div>
              {activeFlagCount > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ fontSize: 11, padding: '1px 6px', height: 20 }}
                  onClick={resetOptions}
                >
                  重置选项
                </button>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px 14px' }}>
              {optionItems.map((item) => (
                <label
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 7,
                    cursor: item.disabled ? 'not-allowed' : 'pointer',
                    opacity: item.disabled ? 0.45 : 1,
                    fontSize: 11.5,
                  }}
                  title={item.disabled ? `当前 ${strategy} 模式不适用 ${item.flag}` : item.desc}
                >
                  <input
                    type="checkbox"
                    data-testid={item.testId}
                    checked={item.checked}
                    disabled={item.disabled}
                    onChange={(e) => item.onChange(e.target.checked)}
                    style={{ marginTop: 2, accentColor: 'var(--accent)' }}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <code className="mono" style={{ fontSize: 11, color: 'var(--text-bright)' }}>{item.flag}</code>
                    <span style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.3 }}>{item.desc}</span>
                  </div>
                </label>
              ))}
            </div>

            {/* Conflict Strategy (-X ours / theirs) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                冲突策略 <code className="mono">(-X)</code>
              </span>
              <select
                className="select"
                data-testid="git-pull-strategy-opt-select"
                style={{ maxWidth: 260, height: 25, fontSize: 11.5 }}
                value={effectiveStrategyOpt}
                disabled={isRebase || isFFOnly}
                onChange={(e) => setStrategyOption(e.target.value as '' | 'ours' | 'theirs')}
              >
                <option value="">默认（冲突时打开三路合并器）</option>
                <option value="ours">-X ours（冲突块优先保留本地修改）</option>
                <option value="theirs">-X theirs（冲突块优先采用远端版本）</option>
              </select>
            </div>
          </div>

          {/* Crisp 1-line command preview */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 10px',
              borderRadius: 6,
              background: 'var(--bg-editor)',
              border: '1px solid var(--border)',
              fontSize: 11.5,
            }}
          >
            <Terminal size={12} color="var(--text-muted)" style={{ flexShrink: 0 }} />
            <code
              className="mono"
              data-testid="git-pull-cmd-preview"
              style={{
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                color: 'var(--cyan)',
                fontSize: 11.5,
              }}
              title={cmdPreview}
            >
              {cmdPreview}
            </code>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ width: 22, height: 22, padding: 0 }}
              title="复制命令"
              onClick={() => navigator.clipboard?.writeText(cmdPreview).catch(() => {})}
            >
              <Copy size={11} />
            </button>
          </div>

          {/* Concise error banner */}
          {errMsg && (
            <div
              data-testid="git-pull-error"
              style={{
                padding: '7px 10px',
                borderRadius: 6,
                background: 'rgba(229, 83, 96, 0.12)',
                border: '1px solid rgba(229, 83, 96, 0.35)',
                color: 'var(--red)',
                fontSize: 11.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{errMsg}</span>
              {onOpenGitConsole && (
                <button
                  type="button"
                  className="toast-action-link"
                  style={{ flexShrink: 0 }}
                  onClick={() => {
                    onClose();
                    onOpenGitConsole();
                  }}
                >
                  查看 Git Console
                </button>
              )}
            </div>
          )}

          {/* Modal Footer */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              拉取后日志自动记录在底部 Git → Console，不会弹出命令行刷屏
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-sm" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="git-pull-submit-btn"
                disabled={busy || loading}
                onClick={handleSubmit}
              >
                <Download size={12} />
                {busy ? 'Pulling...' : 'Pull'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
