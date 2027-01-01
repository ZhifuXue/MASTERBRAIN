export interface JetLiteDesktopBridge {
  apiBase: string;
  token: string;
  platform: string;
  openFolderDialog: () => Promise<string | null>;
  openFileDialog: (filters?: { name: string; extensions: string[] }[]) => Promise<string | null>;
  openExternal?: (url: string) => Promise<void>;
  openAuthWindow?: (url: string, title?: string) => Promise<void>;
  openPersistentWebSession?: (url: string, title?: string) => Promise<void>;
  injectToPersistentWebSession?: (url: string, text: string, autoSend?: boolean) => Promise<{ ok: boolean; injected: boolean; sent: boolean }>;
  getMemoryInfo: () => Promise<{ electronMB: number; privateMB?: number; rendererHeapMB?: number }>;
  trimMemory?: () => Promise<{ electronMB: number }>;
  resolveProxy?: (url?: string) => Promise<{ proxyUrl: string; resolved: boolean }>;
  quitForUpdate?: (opts?: { scriptPath?: string; launchByHost?: boolean; strategy?: string }) => Promise<{ ok: boolean }>;
  setNativeTheme?: (opts: { dark: boolean; bgColor: string; symbolColor: string }) => Promise<void>;
  windowControl?: (action: 'minimize' | 'maximize' | 'fullscreen' | 'close') => Promise<void>;
  reloadWindow?: () => Promise<{ ok: boolean; action?: string }>;
  verifyHealth?: () => Promise<{ healthy: boolean; recovered: boolean }>;
  onMenuAction: (cb: (action: string) => void) => () => void;
  onOpenPath?: (cb: (targetPath: string) => void) => () => void;
  onTriggerUpdateCheck?: (cb: () => void) => () => void;
}

declare global {
  interface Window {
    jetlite?: JetLiteDesktopBridge;
  }
}

export function getApiConfig(): { base: string; token: string } {
  if (window.jetlite?.apiBase) {
    return { base: window.jetlite.apiBase, token: window.jetlite.token || '' };
  }
  const params = new URLSearchParams(window.location.search);
  const port = params.get('port');
  const token = params.get('token') || '';
  if (port) {
    return { base: `http://127.0.0.1:${port}`, token };
  }
  if (window.location.port === '5173') {
    return { base: 'http://127.0.0.1:47921', token };
  }
  return { base: window.location.origin, token };
}

export function wsUrl(path: string, query: Record<string, string> = {}): string {
  const { base, token } = getApiConfig();
  const wsBase = base.replace(/^http/, 'ws');
  const usp = new URLSearchParams(query);
  if (token) usp.set('token', token);
  const qs = usp.toString();
  return `${wsBase}${path}${qs ? `?${qs}` : ''}`;
}

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const { base, token } = getApiConfig();
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> || {}),
  };
  if (token) headers['X-JetLite-Token'] = token;
  if (init?.body && !(init.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${base}${path}`, { ...init, headers });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(text || `HTTP ${res.status}`);
  }
  if (!res.ok) {
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  return json as T;
}

export async function streamSSE(
  path: string,
  body: any,
  onEvent: (evt: { type: string; data: string }) => void,
  signal?: AbortSignal
): Promise<void> {
  const { base, token } = getApiConfig();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['X-JetLite-Token'] = token;

  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const txt = await res.text();
    throw new Error(txt || `HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const chunks = buf.split('\n\n');
    buf = chunks.pop() || '';
    for (const chunk of chunks) {
      const line = chunk.trim();
      if (line.startsWith('data:')) {
        try {
          const parsed = JSON.parse(line.slice(5).trim());
          onEvent(parsed);
        } catch {
          // ignore partial
        }
      }
    }
  }
}
