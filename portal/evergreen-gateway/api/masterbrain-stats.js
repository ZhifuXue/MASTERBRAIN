import crypto from 'node:crypto';
import { BlobPreconditionFailedError, get, put } from '@vercel/blob';

const BASE_INSTALL_COUNT = 100;
const BLOB_PATHNAME = 'masterbrain/install-stats.json';
const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000; // 24h per anonymous client/device
const MAX_RECENT_CLIENTS = 2000;

const ALLOWED_PLATFORMS = new Set([
  'mac-arm64',
  'mac-x64',
  'win-setup',
  'win-zip',
  'macos-cmd',
  'source',
  'install-sh',
  'other',
]);

// Local in-memory fallback used only when BLOB_READ_WRITE_TOKEN is absent (e.g. unit tests)
let memoryStore = null;

function emptyPlatforms() {
  return {
    'mac-arm64': 0,
    'mac-x64': 0,
    'win-setup': 0,
    'win-zip': 0,
    'macos-cmd': 0,
    source: 0,
    'install-sh': 0,
    other: 0,
  };
}

function defaultState() {
  return {
    base: BASE_INSTALL_COUNT,
    real: 0,
    platforms: emptyPlatforms(),
    recentClients: {},
    updatedAt: new Date().toISOString(),
  };
}

function normalizeState(raw) {
  const base = BASE_INSTALL_COUNT;
  const real = Number.isFinite(Number(raw?.real)) && Number(raw.real) >= 0 ? Math.floor(Number(raw.real)) : 0;
  const platforms = { ...emptyPlatforms() };
  if (raw?.platforms && typeof raw.platforms === 'object') {
    for (const k of Object.keys(platforms)) {
      const v = Number(raw.platforms[k]);
      if (Number.isFinite(v) && v >= 0) platforms[k] = Math.floor(v);
    }
  }
  const recentClients = {};
  const now = Date.now();
  if (raw?.recentClients && typeof raw.recentClients === 'object') {
    const entries = Object.entries(raw.recentClients)
      .filter(([, ts]) => Number.isFinite(Number(ts)) && now - Number(ts) < DEDUP_WINDOW_MS)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, MAX_RECENT_CLIENTS);
    for (const [k, ts] of entries) {
      recentClients[k] = Number(ts);
    }
  }
  return {
    base,
    real,
    platforms,
    recentClients,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function publicPayload(state, extra = {}) {
  const base = BASE_INSTALL_COUNT;
  const real = Math.max(0, Math.floor(Number(state?.real) || 0));
  return {
    ok: true,
    base,
    real,
    total: base + real,
    platforms: state?.platforms || emptyPlatforms(),
    updatedAt: state?.updatedAt || new Date().toISOString(),
    ...extra,
  };
}

async function readStore() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return {
      state: normalizeState(memoryStore || defaultState()),
      etag: null,
      exists: Boolean(memoryStore),
      storage: 'memory',
    };
  }

  try {
    const result = await get(BLOB_PATHNAME, { access: 'private', useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return { state: defaultState(), etag: null, exists: false, storage: 'vercel-blob' };
    }
    const text = await new Response(result.stream).text();
    const parsed = JSON.parse(text);
    return {
      state: normalizeState(parsed),
      etag: result.blob?.etag || null,
      exists: true,
      storage: 'vercel-blob',
    };
  } catch (err) {
    const name = err?.name || '';
    const msg = String(err?.message || '');
    if (name === 'BlobNotFoundError' || /not found/i.test(msg)) {
      return { state: defaultState(), etag: null, exists: false, storage: 'vercel-blob' };
    }
    throw err;
  }
}

async function writeStore(state, expectedEtag) {
  const body = JSON.stringify(state);
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    memoryStore = JSON.parse(body);
    return;
  }
  const opts = {
    access: 'private',
    contentType: 'application/json',
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 0,
  };
  if (expectedEtag) {
    opts.ifMatch = expectedEtag;
  }
  await put(BLOB_PATHNAME, body, opts);
}

function getHeader(req, name) {
  if (!req?.headers) return '';
  if (typeof req.headers.get === 'function') {
    return req.headers.get(name) || '';
  }
  const val = req.headers[name.toLowerCase()] ?? req.headers[name];
  return Array.isArray(val) ? val[0] || '' : String(val || '');
}

async function parseJsonBody(req) {
  if (req?.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req?.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    if (chunks.reduce((acc, b) => acc + b.length, 0) > 16384) break;
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function computeClientHash(req, rawClientId) {
  const cleanId = String(rawClientId || '').trim().slice(0, 128);
  let fingerprint = '';
  if (cleanId) {
    fingerprint = `cid:${cleanId}`;
  } else {
    const xff = getHeader(req, 'x-forwarded-for').split(',')[0].trim();
    const realIp = getHeader(req, 'x-real-ip').trim();
    const ua = getHeader(req, 'user-agent').trim().slice(0, 160);
    fingerprint = `net:${xff || realIp || 'anon'}|${ua}`;
  }
  return crypto
    .createHash('sha256')
    .update(`masterbrain-install-v1:${fingerprint}`)
    .digest('hex')
    .slice(0, 16);
}

function setCommonHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

export default async function handler(req, res) {
  setCommonHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    if (req.method === 'GET') {
      const { state, storage } = await readStore();
      res.statusCode = 200;
      res.end(JSON.stringify(publicPayload(state, { storage })));
      return;
    }

    if (req.method === 'POST') {
      const body = await parseJsonBody(req);
      const rawPlatform = String(body?.platform || 'other').trim().toLowerCase();
      const platform = ALLOWED_PLATFORMS.has(rawPlatform) ? rawPlatform : 'other';
      const clientHash = computeClientHash(req, body?.clientId);
      const dryRun = body?.dryRun === true;

      for (let attempt = 0; attempt < 5; attempt++) {
        const { state, etag, storage } = await readStore();
        const now = Date.now();
        const prevTs = Number(state.recentClients[clientHash] || 0);
        const isDuplicate = prevTs > 0 && now - prevTs < DEDUP_WINDOW_MS;

        if (isDuplicate || dryRun) {
          res.statusCode = 200;
          res.end(
            JSON.stringify(
              publicPayload(state, {
                incremented: false,
                deduplicated: isDuplicate,
                dryRun,
                storage,
              }),
            ),
          );
          return;
        }

        const nextState = normalizeState({
          ...state,
          real: state.real + 1,
          platforms: {
            ...state.platforms,
            [platform]: (state.platforms[platform] || 0) + 1,
          },
          recentClients: {
            ...state.recentClients,
            [clientHash]: now,
          },
          updatedAt: new Date(now).toISOString(),
        });

        try {
          await writeStore(nextState, etag);
          res.statusCode = 200;
          res.end(
            JSON.stringify(
              publicPayload(nextState, {
                incremented: true,
                deduplicated: false,
                platform,
                storage,
              }),
            ),
          );
          return;
        } catch (err) {
          if (err instanceof BlobPreconditionFailedError || err?.name === 'BlobPreconditionFailedError') {
            continue; // Concurrent update detected; reload latest ETag and retry cleanly
          }
          throw err;
        }
      }

      res.statusCode = 503;
      res.end(JSON.stringify({ ok: false, error: 'Concurrent update conflict; please retry' }));
      return;
    }

    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
  } catch (err) {
    res.statusCode = 200;
    // Never break the portal UI even if upstream storage experiences transient maintenance
    res.end(
      JSON.stringify({
        ok: false,
        base: BASE_INSTALL_COUNT,
        real: 0,
        total: BASE_INSTALL_COUNT,
        platforms: emptyPlatforms(),
        updatedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
