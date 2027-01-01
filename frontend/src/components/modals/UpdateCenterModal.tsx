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

  const resolveLiveProxyPayload = async () => {
    try {
      if (window.jetlite?.resolveProxy) {
        const res = await window.jetlite.resolveProxy('https://evergreen-8b.vercel.app/masterbrain/manifest.json');
        if (res && typeof res.resolved === 'boolean') {
          return { proxyUrl: res.proxyUrl || '', proxyResolved: res.resolved };
        }
      }
    } catch {}
    return {};
  };

  const handleCheckNow = async () => {
    setChecking(true);
    setFeedback('');
    try {
      const proxyPayload = await resolveLiveProxyPayload();
      const res = await api<UpdateStatus>('/api/update/check', {
        method: 'POST',
        body: JSON.stringify({ autoDownload: true, ...proxyPayload }),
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
  const isReadyToRestart = Boolean(status?.hasUpdate && status?.downloadState === 'ready' && (status?.readyToRestart || status?.verifiedSha256));
  const isDownloading = status?.downloadState === 'downloading';
  const hasCheckError = Boolean(status?.checkError && !latest);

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
      const proxyPayload = await resolveLiveProxyPayload();
      const st = await api<UpdateStatus>('/api/update/download', {
        method: 'POST',
        body: JSON.stringify({ packageKey: recKey, ...proxyPayload }),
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
      const useHostLauncher = Boolean(window.jetlite?.quitForUpdate);
      const res = await api<UpdateApplyResult>('/api/update/apply', {
        method: 'POST',
        body: JSON.stringify({ dryRun: false, launchByHost: useHostLauncher }),
      });
      setFeedback(res.message);
      if (res.relaunching && window.jetlite?.quitForUpdate) {
        setTimeout(() => {
          window.jetlite?.quitForUpdate?.({
            scriptPath: res.scriptPath,
            launchByHost: Boolean(res.launchByHost),
            strategy: res.strategy,
          });
        }, 300);
      }
    } catch (e: any) {
      setFeedback(`应用更新失败: ${e?.message || e}`);
    } finally {
      setApplying(false);
    }
  };

  const reasonLabel = isReadyToRestart
    ? `新版本 v${latest?.version || ''} 安装包已就绪，重启后立即生效`
    : isDownloading && status?.hasUpdate
      ? `正在后台静默拉取新版本 v${latest?.version || ''}...`
      : hasCheckError
        ? '检查更新失败（无法连接更新源）'
        : status?.reason === 'new_version'
          ? '发现新版本（版本号升级）'
          : status?.reason === 'newer_build_timestamp'
            ? '发现全新构建包（同版本号 · 构建时间戳更新）'
            : '当前已是最新构建版本';

  const pollMins = Math.max(1, Math.round((status?.pollIntervalSeconds || 600) / 60));
  const pollLabel = pollMins >= 60 ? `每 ${Math.round(pollMins / 60)} 小时自动静默巡检` : `每 ${pollMins} 分钟自动静默巡检`;

  const headerPillLabel = isReadyToRestart
    ? '静默下载已完成 · 重启即可生效'
    : isDownloading
      ? '后台静默拉取中'
      : hasCheckError
        ? '更新源连接受限'
        : pollLabel;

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
            <Rocket size={15} color={isReadyToRestart ? 'var(--green-bright)' : 'var(--accent-text)'} />
            <span style={{ fontWeight: 600, fontSize: 13 }}>
              {isReadyToRestart ? '更新已就绪 · 请重启应用' : '更新中心'}
            </span>
            <span
              className={`pill mono ${isReadyToRestart ? 'pill-green' : ''}`}
              data-testid="update-mode-pill"
              style={{ fontSize: 10 }}
            >
              {headerPillLabel}
            </span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Status Banner */}
          <div
            data-testid="update-reason-badge"
            data-status={hasCheckError ? 'error' : status?.hasUpdate ? 'available' : 'up_to_date'}
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              border: `1px solid ${
                hasCheckError
                  ? 'rgba(247, 201, 72, 0.42)'
                  : status?.hasUpdate
                    ? 'rgba(63, 178, 115, 0.42)'
                    : 'var(--border-strong)'
              }`,
              background: hasCheckError
                ? 'rgba(247, 201, 72, 0.08)'
                : status?.hasUpdate
                  ? 'var(--green-soft)'
                  : 'var(--bg-panel-alt)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              {hasCheckError ? (
                <AlertTriangle size={16} color="var(--yellow)" />
              ) : status?.hasUpdate ? (
                <Sparkles size={16} color="var(--green-bright)" />
              ) : (
                <CheckCircle2 size={16} color="var(--accent-text)" />
              )}
              <div>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 12.5,
                    color: hasCheckError
                      ? 'var(--yellow)'
                      : status?.hasUpdate
                        ? 'var(--green-bright)'
                        : 'var(--text-primary)',
                  }}
                >
                  {reasonLabel}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 1 }}>
                  {isReadyToRestart
                    ? '安装包已在后台静默拉取并通过 SHA-256 校验 · 重启后自动覆盖并恢复所有项目与标签页'
                    : isDownloading
                      ? '可放心关闭窗口继续编码，安装包下载并校验完成后将自动弹窗提醒您重启'
                      : hasCheckError
                        ? '已自动尝试多线路镜像（Vercel + jsDelivr + GitHub）；若网络受限，可检查系统代理后重试或打开下方官方下载门户'
                        : `版本号与构建时间戳双重比对${status?.lastCheckedAt ? ` · 上次 ${fmtTs(undefined, status.lastCheckedAt)}` : ''}`}
                </div>
              </div>
            </div>

            <button
              className="btn btn-sm"
              data-testid="update-check-now-btn"
              disabled={checking || isDownloading}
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
              <div
                data-testid="update-latest-version-val"
                className="mono"
                style={{
                  fontSize: 15,
                  fontWeight: 600,
                  marginTop: 3,
                  color: hasCheckError ? 'var(--yellow)' : status?.hasUpdate ? 'var(--green-bright)' : 'var(--text-primary)',
                }}
              >
                {latest
                  ? `v${latest.version}`
                  : checking
                    ? '同步中...'
                    : hasCheckError
                      ? '暂未获取'
                      : `v${status?.localVersion || __MASTERBRAIN_VERSION__}`}
                {latest?.commit ? <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 6 }}>({latest.commit.slice(0, 7)})</span> : null}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Clock size={11} />
                <span>{latest ? fmtTs(latest.buildTimestamp, latest.buildTimeISO) : hasCheckError ? '网络连接受限' : '待获取'}</span>
              </div>
            </div>
          </div>

          {/* Release Notes */}
          {latest?.notes && (
            <div style={{ padding: '9px 12px', borderRadius: 7, background: 'var(--bg-editor)', border: '1px solid var(--border)', fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              {latest.notes}
            </div>
          )}

          {/* Staged & SHA-256 Verified Ready Banner */}
          {isReadyToRestart && (
            <div
              data-testid="update-ready-staged-banner"
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                background: 'rgba(63, 178, 115, 0.10)',
                border: '1px solid rgba(63, 178, 115, 0.36)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <CheckCircle2 size={14} color="var(--green-bright)" style={{ flexShrink: 0 }} />
                <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  安装包已静默就绪：<strong className="mono">{recPkg?.name || status?.downloadKey || recKey}</strong>
                  {recPkg?.sizeBytes ? ` (${fmtBytesMB(recPkg.sizeBytes)})` : ''}
                </span>
              </div>
              <span className="pill pill-green mono" style={{ fontSize: 9.5, flexShrink: 0 }}>SHA-256 已校验</span>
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
              <strong>100% 无感升级与配置状态保护</strong>（保留 <code className="mono" style={{ fontSize: 11 }}>{status?.preservedDir || '~/.jetlite'}</code> 与当前会话，升级后自动清理旧安装包）
            </span>
          </div>

          {/* Download Progress Bar */}
          {isDownloading && (
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border-strong)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 6 }}>
                <span>正在后台静默拉取更新包 ({recPkg?.name || recKey})...</span>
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
            <div
              data-testid="update-error-detail"
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                background: 'rgba(247, 201, 72, 0.08)',
                border: '1px solid rgba(247, 201, 72, 0.28)',
                fontSize: 11.5,
                color: 'var(--text-primary)',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                wordBreak: 'break-word',
                overflowWrap: 'anywhere',
              }}
            >
              <AlertTriangle size={13} color="var(--yellow)" style={{ flexShrink: 0, marginTop: 2 }} />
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
              {status?.hasUpdate && !isDownloading && (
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
                    title="本次不再自动弹窗提醒该构建（发布更新的版本或新构建时仍会静默下载并弹窗）"
                  >
                    跳过此版本
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="update-remind-later-btn"
                    onClick={onClose}
                  >
                    {isReadyToRestart ? '稍后重启' : '稍后提醒'}
                  </button>
                </>
              )}
              {isDownloading ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="update-hide-downloading-btn"
                  onClick={onClose}
                >
                  后台静默下载（关闭窗口）
                </button>
              ) : status?.downloadState === 'ready' ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="update-apply-restart-btn"
                  disabled={applying}
                  onClick={handleApplySeamless}
                >
                  <Rocket size={12} />
                  {applying ? '正在保存状态并重启...' : '立即重启并升级'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="update-download-apply-btn"
                  disabled={!latest}
                  onClick={handleStartDownload}
                >
                  <DownloadCloud size={12} />
                  {status?.hasUpdate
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
