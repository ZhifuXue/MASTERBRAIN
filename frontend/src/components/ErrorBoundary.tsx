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
            background: '#0b1018',
            border: '1px solid rgba(92, 232, 255, 0.22)',
            borderRadius: 12,
            padding: 22,
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.65)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: '#5ce8ff' }}>
            MASTERBRAIN 界面异常自动保护
          </div>
          <div style={{ fontSize: 12.5, color: '#a8b7c9', lineHeight: 1.6 }}>
            渲染层捕获到一次意外异常，已阻止白屏并保护你当前已保存的工作区与未保存草稿。点击下方按钮即可 1 秒恢复全部标签页：
          </div>
          <pre
            style={{
              margin: 0,
              padding: '10px 12px',
              borderRadius: 8,
              background: '#05080d',
              border: '1px solid rgba(255, 73, 108, 0.35)',
              color: '#ff7d96',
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
                border: '1px solid rgba(140, 205, 240, 0.25)',
                background: '#0f1622',
                color: '#eaf2f8',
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
                background: '#00c8e6',
                color: '#041219',
                fontWeight: 700,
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
