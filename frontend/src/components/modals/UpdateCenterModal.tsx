import React, { useEffect, useState } from 'react';
import {
  CheckCircle2, Clock, DownloadCloud, ExternalLink, RefreshCw,
  Rocket, ShieldCheck, Sparkles, X, AlertTriangle,
} from 'lucide-react';
import { api } from '../../api/client';
import { UpdateApplyResult, UpdateStatus } from '../../types';

interface UpdateCenterModalProps {
  open: boolean;
  initialStatus?: UpdateStatus | null;
  onClose: () => void;
  onStatusChange?: (st: UpdateStatus) => void;
  onBeforeApplyFlush?: () => Promise<void>;
}

function fmtBytesMB(b?: number): string {
  if (!b || b <= 0) return '';
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtTs(ts?: number, iso?: string): string {
  if (ts && ts > 0) {
    try {
      return new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false });
    } catch {}
  }
  if (iso) {
    try {
      return new Date(iso).toLocaleString('zh-CN', { hour12: false });
    } catch {}
  }
  return '本地开发构建';
}

export const UpdateCenterModal: React.FC<UpdateCenterModalProps> = ({
  open,
  initialStatus,
  onClose,
  onStatusChange,
  onBeforeApplyFlush,
}) => {
  const [status, setStatus] = useState<UpdateStatus | null>(initialStatus || null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [feedback, setFeedback] = useState<string>('');

  const syncStatus = (next: UpdateStatus) => {
    setStatus(next);
    onStatusChange?.(next);
  };

  const handleCheckNow = async () => {
    setChecking(true);
    setFeedback('');
    try {
      const res = await api<UpdateStatus>('/api/update/check', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      syncStatus(res);
    } catch (e: any) {
      setFeedback(`检查更新失败: ${e?.message || e}`);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (initialStatus) {
      setStatus(initialStatus);
    }
  }, [initialStatus]);

  useEffect(() => {
    if (!open) return;
    if (initialStatus?.hasUpdate && initialStatus?.latestManifest) {
      return;
    }
    api<UpdateStatus>('/api/update/status')
      .then((st) => {
        syncStatus(st);
        if (!st.latestManifest) {
          handleCheckNow();
        }
      })
      .catch(() => {});
  }, [open]);

  // Poll download progress while downloading
  useEffect(() => {
    if (!open || status?.downloadState !== 'downloading') return;
    const t = setInterval(async () => {
      try {
        const st = await api<UpdateStatus>('/api/update/status');
        syncStatus(st);
      } catch {}
    }, 650);
    return () => clearInterval(t);
  }, [open, status?.downloadState]);

  if (!open) return null;

  const latest = status?.latestManifest;
  const recKey = status?.recommendedKey || 'win-x64-setup';
  const recPkg = latest?.packages?.[recKey];
  const portalUrl = status?.portalUrl || 'https://evergreen-8b.vercel.app/masterbrain';

  const openPortal = () => {
    if (window.jetlite?.openExternal) {
      window.jetlite.openExternal(portalUrl);
    } else {
      api('/api/system/open-url', { method: 'POST', body: JSON.stringify({ url: portalUrl }) }).catch(() => {});
    }
  };

  const handleStartDownload = async () => {
    setFeedback('');
    try {
      if (onBeforeApplyFlush) {
        await onBeforeApplyFlush();
      }
      const st = await api<UpdateStatus>('/api/update/download', {
        method: 'POST',
        body: JSON.stringify({ packageKey: recKey }),
      });
      syncStatus(st);
    } catch (e: any) {
      setFeedback(`下载失败: ${e?.message || e}`);
    }
  };

  const handleApplySeamless = async () => {
    setApplying(true);
    setFeedback('');
    try {
      if (onBeforeApplyFlush) {
        await onBeforeApplyFlush();
      }
      const res = await api<UpdateApplyResult>('/api/update/apply', {
        method: 'POST',
        body: JSON.stringify({ dryRun: false }),
      });
      setFeedback(res.message);
      if (res.relaunching && window.jetlite?.quitForUpdate) {
        setTimeout(() => {
          window.jetlite?.quitForUpdate?.();
        }, 450);
      }
    } catch (e: any) {
      setFeedback(`应用更新失败: ${e?.message || e}`);
    } finally {
      setApplying(false);
    }
  };

  const reasonLabel =
    status?.reason === 'new_version'
      ? '发现新版本（版本号升级）'
      : status?.reason === 'newer_build_timestamp'
        ? '发现全新构建包（同版本号 · 构建时间戳更新）'
        : '当前已是最新构建版本';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        data-testid="update-center-modal"
        style={{ width: 640, maxWidth: '94vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Rocket size={15} color="var(--accent-text)" />
            <span style={{ fontWeight: 600, fontSize: 13 }}>更新中心</span>
            <span className="pill mono" style={{ fontSize: 10 }}>每小时自动检查</span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Status Banner */}
          <div
            data-testid="update-reason-badge"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              border: `1px solid ${status?.hasUpdate ? 'rgba(63, 178, 115, 0.36)' : 'var(--border-strong)'}`,
              background: status?.hasUpdate ? 'var(--green-soft)' : 'var(--bg-panel-alt)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              {status?.hasUpdate ? (
                <Sparkles size={16} color="var(--green-bright)" />
              ) : (
                <CheckCircle2 size={16} color="var(--accent-text)" />
              )}
              <div>
                <div style={{ fontWeight: 600, fontSize: 12.5, color: status?.hasUpdate ? 'var(--green-bright)' : 'var(--text-primary)' }}>
                  {reasonLabel}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 1 }}>
                  版本号与构建时间戳双重比对{status?.lastCheckedAt ? ` · 上次 ${fmtTs(undefined, status.lastCheckedAt)}` : ''}
                </div>
              </div>
            </div>

            <button
              className="btn btn-sm"
              data-testid="update-check-now-btn"
              disabled={checking}
              onClick={handleCheckNow}
              style={{ flexShrink: 0 }}
            >
              <RefreshCw size={12} className={checking ? 'spin' : ''} />
              {checking ? '检查中...' : '立即检查'}
            </button>
          </div>

          {/* Dual Version + Timestamp Comparison Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>当前版本</div>
              <div className="mono" style={{ fontSize: 15, fontWeight: 600, marginTop: 3 }}>
                v{status?.localVersion || __MASTERBRAIN_VERSION__}
                {status?.localCommit ? <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 6 }}>({status.localCommit.slice(0, 7)})</span> : null}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Clock size={11} />
                <span>{fmtTs(status?.localBuildTimestamp, status?.localBuildTimeISO)}</span>
              </div>
            </div>

            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border-strong)' }}>
              <div style={{ fontSize: 10.5, color: 'var(--accent-text)' }}>最新版本</div>
              <div className="mono" style={{ fontSize: 15, fontWeight: 600, marginTop: 3, color: status?.hasUpdate ? 'var(--green-bright)' : 'var(--text-primary)' }}>
                {latest ? `v${latest.version}` : checking ? '同步中...' : `v${status?.localVersion || __MASTERBRAIN_VERSION__}`}
                {latest?.commit ? <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 6 }}>({latest.commit.slice(0, 7)})</span> : null}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Clock size={11} />
                <span>{latest ? fmtTs(latest.buildTimestamp, latest.buildTimeISO) : '待获取'}</span>
              </div>
            </div>
          </div>

          {/* Release Notes */}
          {latest?.notes && (
            <div style={{ padding: '9px 12px', borderRadius: 7, background: 'var(--bg-editor)', border: '1px solid var(--border)', fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              {latest.notes}
            </div>
          )}

          {/* Zero-Data-Loss Non-Destructive Shield */}
          <div
            data-testid="update-preserve-guarantee"
            style={{
              padding: '8px 11px',
              borderRadius: 7,
              background: 'var(--accent-soft)',
              border: '1px solid rgba(53, 116, 240, 0.25)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 11.5,
            }}
          >
            <ShieldCheck size={14} color="var(--accent-text)" style={{ flexShrink: 0 }} />
            <span style={{ color: 'var(--text-primary)' }}>
              <strong>100% 无感升级与配置状态保护</strong>（保留 <code className="mono" style={{ fontSize: 11 }}>{status?.preservedDir || '~/.jetlite'}</code> 与当前会话）
            </span>
          </div>

          {/* Download Progress Bar */}
          {status?.downloadState === 'downloading' && (
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border-strong)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 6 }}>
                <span>正在拉取更新包 ({recPkg?.name || recKey})...</span>
                <span className="mono">
                  {status.progressPct}% ({fmtBytesMB(status.downloadedBytes)}{status.totalBytes ? ` / ${fmtBytesMB(status.totalBytes)}` : ''})
                </span>
              </div>
              <div style={{ height: 6, borderRadius: 999, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${Math.max(3, status.progressPct)}%`,
                    background: 'linear-gradient(90deg, var(--accent) 0%, var(--green-bright) 100%)',
                    transition: 'width 0.25s ease',
                  }}
                />
              </div>
            </div>
          )}

          {(status?.checkError || status?.downloadError || feedback) && (
            <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(247, 201, 72, 0.08)', border: '1px solid rgba(247, 201, 72, 0.28)', fontSize: 11.5, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={13} color="var(--yellow)" style={{ flexShrink: 0 }} />
              <span>{feedback || status?.downloadError || status?.checkError}</span>
            </div>
          )}

          {/* Footer Action Buttons */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 4 }}>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="update-open-portal-btn"
              onClick={openPortal}
              title={portalUrl}
            >
              <ExternalLink size={12} color="var(--accent-text)" />
              官方下载门户 (evergreen-8b.vercel.app/masterbrain)
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {status?.hasUpdate && status?.downloadState !== 'downloading' && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-testid="update-skip-version-btn"
                    onClick={() => {
                      const key = `${latest?.version || ''}@${latest?.buildTimestamp || latest?.commit || ''}`;
                      if (key) {
                        try {
                          window.localStorage.setItem('masterbrain:skippedUpdateKey', key);
                        } catch {}
                      }
                      onClose();
                    }}
                    title="本次不再自动弹窗提醒该构建（发布更新的版本或新构建时仍会自动弹窗）"
                  >
                    跳过此版本
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="update-remind-later-btn"
                    onClick={onClose}
                  >
                    稍后提醒
                  </button>
                </>
              )}
              {status?.downloadState === 'ready' ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="update-apply-restart-btn"
                  disabled={applying}
                  onClick={handleApplySeamless}
                >
                  <Rocket size={12} />
                  {applying ? '正在保存状态并升级...' : '立即无感升级并恢复现场'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="update-download-apply-btn"
                  disabled={status?.downloadState === 'downloading' || !latest}
                  onClick={handleStartDownload}
                >
                  <DownloadCloud size={12} />
                  {status?.downloadState === 'downloading'
                    ? '正在后台拉取...'
                    : status?.hasUpdate
                      ? `一键拉取更新包 (${fmtBytesMB(recPkg?.sizeBytes) || recKey})`
                      : '重新拉取最新安装包'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
