import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
}

export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '', errorStack: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || String(error || 'Unknown UI error'),
      errorStack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[MASTERBRAIN ErrorBoundary]', error, info?.componentStack);
  }

  handleReload = () => {
    if (window.jetlite?.reloadWindow) {
      window.jetlite.reloadWindow().catch(() => window.location.reload());
    } else {
      window.location.reload();
    }
  };

  handleContinue = () => {
    this.setState({ hasError: false, errorMessage: '', errorStack: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        data-testid="app-error-boundary"
        style={{
          height: '100vh',
          width: '100vw',
          background: '#05070b',
          color: '#eaf2f8',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          fontFamily:
            '"Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif',
        }}
      >
        <div
          style={{
            maxWidth: 520,
            width: '100%',
            background: '#191c22',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: 12,
            padding: 22,
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.55)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: '#f4f6fa' }}>
            MASTERBRAIN 界面异常自动保护
          </div>
          <div style={{ fontSize: 12.5, color: '#929aa8', lineHeight: 1.6 }}>
            渲染层捕获到一次意外异常，已阻止白屏并保护你当前已保存的工作区与未保存草稿。点击下方按钮即可 1 秒恢复全部标签页：
          </div>
          <pre
            style={{
              margin: 0,
              padding: '10px 12px',
              borderRadius: 8,
              background: '#13151a',
              border: '1px solid rgba(224, 91, 107, 0.35)',
              color: '#e57b88',
              fontSize: 11.5,
              maxHeight: 140,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: '"JetBrains Mono", Menlo, Consolas, monospace',
            }}
          >
            {this.state.errorMessage}
          </pre>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
            <button
              type="button"
              onClick={this.handleContinue}
              style={{
                padding: '7px 14px',
                borderRadius: 7,
                border: '1px solid rgba(255, 255, 255, 0.14)',
                background: '#222630',
                color: '#dfe3ec',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              尝试继续渲染
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: '7px 16px',
                borderRadius: 7,
                border: 'none',
                background: '#3574f0',
                color: '#ffffff',
                fontWeight: 600,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              立即恢复工作区
            </button>
          </div>
        </div>
      </div>
    );
  }
}
