import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, ExternalLink, Puzzle, Play, Layers, Globe, Sparkles } from 'lucide-react';
import { api, getApiConfig } from '../../api/client';
import { OpenTab, PlannedFileChange, PluginManifest } from '../../types';
import { JoyCodeToolWindow } from './JoyCodeToolWindow';

export interface PluginToolWindowHostProps {
  plugin: PluginManifest;
  workspaceRoot: string;
  activeTheme: string;
  activeTab?: OpenTab;
  selectedText?: string;
  pendingPrompt?: { text: string; nonce: number } | null;
  onOpenDiff?: (change: PlannedFileChange) => void;
  onFilesChanged?: (paths: string[]) => void;
  onToast?: (msg: string) => void;
}

export const PluginToolWindowHost: React.FC<PluginToolWindowHostProps> = React.memo(({
  plugin,
  workspaceRoot,
  activeTheme,
  activeTab,
  selectedText,
  pendingPrompt,
  onOpenDiff,
  onFilesChanged,
  onToast,
}) => {
  const isJoyCode =
    plugin.uiAdapter === 'joycode-native' ||
    `${plugin.id} ${plugin.name}`.toLowerCase().includes('joycode');

  const [viewMode, setViewMode] = useState<'jcef' | 'native' | 'actions'>(() => {
    if (plugin.hasWebView) return 'jcef';
    if (isJoyCode) return 'native';
    return 'actions';
  });
  const [iframeNonce, setIframeNonce] = useState(0);
  const [lastRpcLog, setLastRpcLog] = useState('');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    setViewMode(plugin.hasWebView ? 'jcef' : isJoyCode ? 'native' : 'actions');
  }, [plugin.id, plugin.hasWebView, isJoyCode]);

  // Listen for postMessage events coming from embedded JCEF plugin WebView iframe
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data && ev.data.__mbPluginRpc && ev.data.pluginId === plugin.id) {
        setLastRpcLog(`RPC: ${ev.data.method}`);
        if (ev.data.method === 'showNotification' && ev.data.params?.message) {
          onToast?.(`[${plugin.name}] ${ev.data.params.message}`);
        }
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [plugin.id, plugin.name, onToast]);

  // Propagate IDE theme changes into embedded JCEF WebView
  useEffect(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage({ __mbTheme: activeTheme }, '*');
    } catch {}
  }, [activeTheme]);

  // Pure native JoyCode without a separate JCEF bundle -> render authentic JoyCode Tool Window full-height!
  if (isJoyCode && !plugin.hasWebView && viewMode === 'native') {
    return (
      <div data-testid="plugin-toolwindow-host" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <JoyCodeToolWindow
          workspaceRoot={workspaceRoot}
          activeTab={activeTab}
          selectedText={selectedText}
          pendingPrompt={pendingPrompt}
          onOpenDiff={onOpenDiff}
          onFilesChanged={onFilesChanged}
          onToast={onToast}
        />
      </div>
    );
  }

  const { base, token } = getApiConfig();
  const tokSeg = encodeURIComponent(token || '_');
  const entryPath = (plugin.webViewEntry || 'index.html').replace(/^\/+/, '');
  const webViewUrl = `${base}/plugin-webview/${tokSeg}/${encodeURIComponent(plugin.id)}/${entryPath}?v=${iframeNonce}`;

  const invokePluginAction = async (actId: string, actText: string) => {
    try {
      await api('/api/plugins/jcef-rpc', {
        method: 'POST',
        body: JSON.stringify({ pluginId: plugin.id, method: 'action', params: { actionId: actId, text: actText } }),
      });
      onToast?.(`已触发插件动作：${actText}`);
    } catch (err: any) {
      onToast?.(`动作执行失败: ${err.message}`);
    }
  };

  return (
    <div
      data-testid="plugin-toolwindow-host"
      style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg-panel)' }}
    >
      {/* Plugin Tool Window Header */}
      <div className="panel-header" style={{ gap: 6 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {plugin.iconDataUrl ? (
            <img src={plugin.iconDataUrl} alt="" style={{ width: 15, height: 15, borderRadius: 3, flexShrink: 0 }} />
          ) : (
            <Puzzle size={13} color="var(--orange)" />
          )}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{plugin.name}</span>
          {plugin.version && <span className="pill" style={{ fontSize: 9.5 }}>v{plugin.version}</span>}
        </span>
        <div style={{ display: 'flex', gap: 3 }}>
          {plugin.hasWebView && viewMode === 'jcef' && (
            <>
              <button className="btn btn-ghost btn-sm" title="刷新插件前端" onClick={() => setIframeNonce((n) => n + 1)}>
                <RefreshCw size={11} />
              </button>
              <a
                href={webViewUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-ghost btn-sm"
                title="在独立窗口打开"
              >
                <ExternalLink size={11} />
              </a>
            </>
          )}
        </div>
      </div>

      {/* Mode Switcher Bar: Original JCEF WebView | Native Enhanced Workbench | Actions */}
      <div style={{ padding: '5px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
        <div className="segmented" style={{ width: '100%', display: 'flex' }}>
          {plugin.hasWebView && (
            <button
              className={`seg-btn ${viewMode === 'jcef' ? 'active' : ''}`}
              style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
              data-testid="plugin-mode-jcef"
              onClick={() => setViewMode('jcef')}
            >
              <Globe size={11} /> 原版界面 (JCEF)
            </button>
          )}
          {isJoyCode && (
            <button
              className={`seg-btn ${viewMode === 'native' ? 'active' : ''}`}
              style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
              data-testid="plugin-mode-native"
              onClick={() => setViewMode('native')}
            >
              <Sparkles size={11} /> 增强工作台
            </button>
          )}
          <button
            className={`seg-btn ${viewMode === 'actions' ? 'active' : ''}`}
            style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
            data-testid="plugin-mode-actions"
            onClick={() => setViewMode('actions')}
          >
            <Layers size={11} /> 插件动作 ({plugin.actions?.length || 0})
          </button>
        </div>
      </div>

      {/* Body */}
      {viewMode === 'jcef' && plugin.hasWebView ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <iframe
            ref={iframeRef}
            key={`${plugin.id}-${iframeNonce}`}
            data-testid="plugin-jcef-iframe"
            title={plugin.name}
            src={webViewUrl}
            style={{ flex: 1, width: '100%', border: 'none', background: 'var(--bg-editor)' }}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
          />
          {lastRpcLog && (
            <div style={{ padding: '3px 8px', fontSize: 10, color: 'var(--text-muted)', borderTop: '1px solid var(--border)' }}>
              JCEF Bridge Connected · {lastRpcLog}
            </div>
          )}
        </div>
      ) : viewMode === 'native' && isJoyCode ? (
        <div style={{ flex: 1, minHeight: 0 }}>
          <JoyCodeToolWindow
            workspaceRoot={workspaceRoot}
            activeTab={activeTab}
            selectedText={selectedText}
            pendingPrompt={pendingPrompt}
            onOpenDiff={onOpenDiff}
            onFilesChanged={onFilesChanged}
            onToast={onToast}
          />
        </div>
      ) : (
        <div className="panel-body" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ padding: 9, borderRadius: 8, background: 'var(--bg-panel-alt)', border: '1px solid var(--border)', fontSize: 11.5, lineHeight: 1.5 }}>
            <div style={{ fontWeight: 600, marginBottom: 3 }}>{plugin.name}</div>
            <div style={{ color: 'var(--text-secondary)' }}>{plugin.compatNote || plugin.description || 'JetBrains 兼容插件工具窗口'}</div>
            {plugin.toolWindows && plugin.toolWindows.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {plugin.toolWindows.map((tw) => (
                  <span key={tw.id} className="pill pill-blue">ToolWindow: {tw.title} ({tw.anchor})</span>
                ))}
              </div>
            )}
          </div>
          {(plugin.actions || []).length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {(plugin.actions || []).map((act) => (
                <button
                  key={act.id}
                  className="btn btn-sm"
                  style={{ justifyContent: 'flex-start', padding: '6px 8px' }}
                  onClick={() => invokePluginAction(act.id, act.text)}
                >
                  <Play size={11} color="var(--green-bright)" />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{act.text}</span>
                </button>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              此插件未声明额外 Actions；若该插件内置 JCEF WebView 资源，重新导入 .jar/.zip 后将自动提取并渲染原版界面。
            </div>
          )}
        </div>
      )}
    </div>
  );
});
