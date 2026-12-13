import React, { useEffect, useRef, useState } from 'react';
import { DownloadCloud, FolderOpen, GitBranch, KeyRound, Loader2, RefreshCw, X } from 'lucide-react';
import { api } from '../../api/client';
import { GitCloneResult } from '../../types';

export interface GitCloneModalProps {
  open: boolean;
  defaultProjectsDir: string;
  onClose: () => void;
  onClonedOrPulled: (targetDir: string, action: string, branch?: string) => void;
}

function deriveRepoDirName(rawUrl: string): string {
  let u = rawUrl.trim();
  const qIdx = u.search(/[?#]/);
  if (qIdx >= 0) u = u.slice(0, qIdx);
  u = u.replace(/[\\/]+$/, '');
  if (u.toLowerCase().endsWith('.git')) {
    u = u.slice(0, -4);
  }
  u = u.replace(/[\\/]+$/, '');
  const m = u.split(/[\\/:]/).filter(Boolean);
  const last = m.length > 0 ? m[m.length - 1] : '';
  return last.replace(/[<>:"/\\|?*]/g, '-').trim() || '';
}

export const GitCloneModal: React.FC<GitCloneModalProps> = ({
  open,
  defaultProjectsDir,
  onClose,
  onClonedOrPulled,
}) => {
  const [repoUrl, setRepoUrl] = useState('');
  const [parentDir, setParentDir] = useState('');
  const [dirName, setDirName] = useState('');
  const [dirNameTouched, setDirNameTouched] = useState(false);
  const [branch, setBranch] = useState('');
  const [shallow, setShallow] = useState(false);
  const [submodules, setSubmodules] = useState(false);
  const [pullIfExists, setPullIfExists] = useState(true);
  const [showAuth, setShowAuth] = useState(false);
  const [authUser, setAuthUser] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [drives, setDrives] = useState<{ name: string; path: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GitCloneResult | null>(null);
  const [errMsg, setErrMsg] = useState('');
  const urlRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setErrMsg('');
      setResult(null);
      if (!parentDir) {
        setParentDir(defaultProjectsDir || '');
      }
      api<{ name: string; path: string }[]>('/api/workspace/drives')
        .then((list) => setDrives(list || []))
        .catch(() => {});
      const t = setTimeout(() => urlRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [open, defaultProjectsDir]);

  if (!open) return null;

  const handleUrlChange = (val: string) => {
    setRepoUrl(val);
    if (!dirNameTouched) {
      setDirName(deriveRepoDirName(val));
    }
    if (errMsg) setErrMsg('');
  };

  const handleBrowseParent = async () => {
    if (window.jetlite?.openFolderDialog) {
      const picked = await window.jetlite.openFolderDialog();
      if (picked) setParentDir(picked);
    }
  };

  const sep = (parentDir || defaultProjectsDir).includes('\\') ? '\\' : '/';
  const effectiveDirName = dirName.trim() || deriveRepoDirName(repoUrl) || 'project';
  const fullTargetPreview = parentDir.trim()
    ? `${parentDir.trim().replace(/[\\/]+$/, '')}${sep}${effectiveDirName}`
    : effectiveDirName;

  const executeClone = async (forcePullExisting = pullIfExists) => {
    if (!repoUrl.trim() && !forcePullExisting) {
      setErrMsg('请输入 Git 仓库地址（支持 GitHub / GitLab / Gitee / 自建 Git HTTPS 或 SSH 地址）');
      urlRef.current?.focus();
      return;
    }
    setBusy(true);
    setErrMsg('');
    setResult(null);
    try {
      const res = await api<GitCloneResult>('/api/git/clone', {
        method: 'POST',
        body: JSON.stringify({
          url: repoUrl.trim(),
          parentDir: parentDir.trim(),
          dirName: dirName.trim() || deriveRepoDirName(repoUrl),
          branch: branch.trim(),
          depth: shallow ? 1 : 0,
          recurseSubmodules: submodules,
          authUser: authUser.trim(),
          authToken: authToken.trim(),
          pullIfExists: forcePullExisting,
          autoOpen: true,
        }),
      });
      setResult(res);
      if (res.ok && res.targetDir) {
        onClonedOrPulled(res.targetDir, res.action, res.branch);
        onClose();
      } else if (res.errorMessage) {
        setErrMsg(res.errorMessage);
      }
    } catch (e: any) {
      setErrMsg(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 11500 }}
      onClick={() => !busy && onClose()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          onClose();
        } else if (e.key === 'Enter' && !busy) {
          e.preventDefault();
          e.stopPropagation();
          executeClone();
        }
      }}
    >
      <div className="modal" style={{ width: 600, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <DownloadCloud size={16} color="var(--accent-hover)" />
            <span>从 Git 克隆 / 拉取工程 · Get from Version Control</span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Repository URL */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
              Git 仓库地址 (Repository URL · HTTPS / SSH / 本地裸仓库)
            </label>
            <input
              ref={urlRef}
              className="input"
              data-testid="git-clone-url-input"
              style={{ width: '100%', padding: '8px 10px', fontSize: 13, fontFamily: 'var(--font-mono)' }}
              placeholder="https://github.com/org/project.git 或 git@github.com:org/project.git"
              value={repoUrl}
              onChange={(e) => handleUrlChange(e.target.value)}
              disabled={busy}
            />
          </div>

          {/* Parent Directory & Target Folder Name */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
                存放父目录 (Parent Directory)
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  data-testid="git-clone-parent-input"
                  style={{ flex: 1, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                  placeholder="~/JetLiteProjects"
                  value={parentDir}
                  onChange={(e) => setParentDir(e.target.value)}
                  disabled={busy}
                />
                {window.jetlite?.openFolderDialog && (
                  <button type="button" className="btn btn-sm" onClick={handleBrowseParent} disabled={busy}>
                    <FolderOpen size={13} /> 浏览
                  </button>
                )}
              </div>
              {!window.jetlite?.openFolderDialog && drives.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {drives.slice(0, 4).map((d) => (
                    <button
                      key={d.path}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ fontSize: 10.5, padding: '1px 6px' }}
                      onClick={() => setParentDir(d.path)}
                    >
                      {d.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
                工程文件夹名 (Directory Name)
              </label>
              <input
                className="input"
                data-testid="git-clone-dirname-input"
                style={{ width: '100%', fontSize: 12, fontFamily: 'var(--font-mono)' }}
                placeholder="自动识别仓库名"
                value={dirName}
                onChange={(e) => {
                  setDirName(e.target.value);
                  setDirNameTouched(e.target.value.trim().length > 0);
                }}
                disabled={busy}
              />
            </div>
          </div>

          {/* Branch + Clone Options */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 10, alignItems: 'end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
                <GitBranch size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
                指定分支 / Tag (可选，留空为默认分支)
              </label>
              <input
                className="input"
                style={{ width: '100%', fontSize: 12, fontFamily: 'var(--font-mono)' }}
                placeholder="例如 main, develop"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                disabled={busy}
              />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, paddingBottom: 4 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={pullIfExists}
                  onChange={(e) => setPullIfExists(e.target.checked)}
                  disabled={busy}
                />
                <span>已存在则直接打开并 Pull 更新</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={shallow}
                  onChange={(e) => setShallow(e.target.checked)}
                  disabled={busy}
                />
                <span>浅克隆 (--depth 1)</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={submodules}
                  onChange={(e) => setSubmodules(e.target.checked)}
                  disabled={busy}
                />
                <span>包含子模块</span>
              </label>
            </div>
          </div>

          {/* Optional Private Repo Token */}
          <div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ fontSize: 11.5, padding: '2px 6px' }}
              onClick={() => setShowAuth((v) => !v)}
            >
              <KeyRound size={12} /> {showAuth ? '收起私有仓库 Token 认证' : '私有 HTTPS 仓库认证 (PAT Token，可选)'}
            </button>
            {showAuth && (
              <div
                style={{
                  marginTop: 6,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border)',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1.8fr',
                  gap: 8,
                }}
              >
                <input
                  className="input"
                  style={{ fontSize: 12 }}
                  placeholder="用户名 (可选，默认 oauth2)"
                  value={authUser}
                  onChange={(e) => setAuthUser(e.target.value)}
                  disabled={busy}
                />
                <input
                  type="password"
                  className="input"
                  style={{ fontSize: 12, fontFamily: 'var(--font-mono)' }}
                  placeholder="Personal Access Token (仅内存传递，不落盘)"
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                  disabled={busy}
                />
              </div>
            )}
          </div>

          {/* Target Preview */}
          <div
            style={{
              fontSize: 11,
              color: 'var(--text-muted)',
              fontFamily: 'var(--font-mono)',
              padding: '6px 10px',
              borderRadius: 6,
              background: 'var(--bg-input)',
              border: '1px solid var(--border)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={fullTargetPreview}
          >
            本地路径预览: {fullTargetPreview}
          </div>

          {/* Error or Existing Repo Recovery */}
          {errMsg && (
            <div
              style={{
                fontSize: 12,
                color: '#ff858f',
                background: 'rgba(229, 83, 96, 0.12)',
                border: '1px solid rgba(229, 83, 96, 0.3)',
                borderRadius: 8,
                padding: '9px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{errMsg}</div>
              {result?.isGitRepo && result.targetDir && (
                <div style={{ display: 'flex', gap: 8 }}>
                  {!pullIfExists && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => executeClone(true)}
                      disabled={busy}
                    >
                      <RefreshCw size={12} /> 打开并执行 Git Pull
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      onClonedOrPulled(result.targetDir, 'opened', result.branch);
                      onClose();
                    }}
                  >
                    <FolderOpen size={12} /> 直接打开该本地工程
                  </button>
                </div>
              )}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 }}>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              取消 (Esc)
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="git-clone-submit-btn"
              onClick={() => executeClone()}
              disabled={busy}
            >
              {busy ? (
                <>
                  <Loader2 size={13} className="spin" /> 正在克隆 / 拉取工程...
                </>
              ) : (
                <>
                  <DownloadCloud size={13} /> 克隆 / 拉取并打开工程
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
