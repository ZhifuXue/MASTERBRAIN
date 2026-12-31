export const config = {
  runtime: 'edge',
};

const PACKAGES = {
  'win-setup': {
    fileId: '1rRKbrDUPBU59tLBkpO0sM8J-7EyDKra2',
    fallbackName: 'MASTERBRAIN-Setup-win-x64.exe',
  },
  'win-zip': {
    fileId: '1Ve9EO_7lAMqDNCjd0clr9bJT7iQRwGY5',
    fallbackName: 'MASTERBRAIN-win-x64.zip',
  },
  'mac-arm64': {
    fileId: '1NNWR_HqkNJTPrP3pa14nZxY-BcVdjhUj',
    fallbackName: 'MASTERBRAIN-mac-arm64.zip',
  },
  'mac-x64': {
    fileId: '10Yq62q_0nIPeCkO6rY57iYMAOXGTiRcX',
    fallbackName: 'MASTERBRAIN-mac-x64.zip',
  },
  'macos-installer': {
    fileId: '14X0eMQqB8dv0GDciDvrLA7Ju6uEFHbP7',
    fallbackName: 'Install-macOS.command',
  },
  source: {
    fileId: '1A6xwW2LIU_JmBbQLkWenmbQw2yD3SXQu',
    fallbackName: 'MASTERBRAIN-source.tar.gz',
  },
};

function buildDriveUrl(fileId) {
  return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
}

function parseDriveConfirmUrl(html, fileId) {
  // Fallback parser if Google Drive ever returns an HTML virus-scan confirmation form
  const actionMatch = html.match(/action=["']([^"']+)["']/i);
  const baseAction = actionMatch ? actionMatch[1].replace(/&amp;/g, '&') : 'https://drive.usercontent.google.com/download';
  const params = new URLSearchParams();
  const inputRe = /<input[^>]+type=["']hidden["'][^>]*>/gi;
  let m;
  while ((m = inputRe.exec(html)) !== null) {
    const tag = m[0];
    const nameM = tag.match(/name=["']([^"']+)["']/i);
    const valM = tag.match(/value=["']([^"']*)["']/i);
    if (nameM && nameM[1]) {
      params.set(nameM[1], valM ? valM[1] : '');
    }
  }
  if (!params.has('id')) params.set('id', fileId);
  if (!params.has('export')) params.set('export', 'download');
  if (!params.has('confirm')) params.set('confirm', 't');
  const sep = baseAction.includes('?') ? '&' : '?';
  return `${baseAction}${sep}${params.toString()}`;
}

function extractCookiePairs(respHeaders) {
  const raw = respHeaders.get('set-cookie');
  if (!raw) return '';
  // Split multiple Set-Cookie headers safely without splitting Expires weekday commas
  const parts = raw.split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/);
  return parts
    .map((p) => p.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

async function fetchDriveBinary(fileId, method, forwardHeaders) {
  const upstreamUrl = buildDriveUrl(fileId);
  let resp = await fetch(upstreamUrl, {
    method,
    headers: forwardHeaders,
    redirect: 'follow',
  });

  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (resp.ok && ct.includes('text/html')) {
    let htmlResp = resp;
    if (method === 'HEAD') {
      const probeHeaders = new Headers(forwardHeaders);
      probeHeaders.delete('range');
      probeHeaders.delete('if-range');
      htmlResp = await fetch(upstreamUrl, {
        method: 'GET',
        headers: probeHeaders,
        redirect: 'follow',
      });
    }
    const htmlCt = (htmlResp.headers.get('content-type') || '').toLowerCase();
    if (htmlResp.ok && htmlCt.includes('text/html')) {
      const html = await htmlResp.text();
      const confirmUrl = parseDriveConfirmUrl(html, fileId);
      const retryHeaders = new Headers(forwardHeaders);
      const cookieHeader = extractCookiePairs(htmlResp.headers);
      if (cookieHeader) retryHeaders.set('Cookie', cookieHeader);
      resp = await fetch(confirmUrl, {
        method,
        headers: retryHeaders,
        redirect: 'follow',
      });
    } else {
      resp = htmlResp;
    }
  }
  return resp;
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, If-Range',
      },
    });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const url = new URL(req.url);
  let pkgKey = (url.searchParams.get('pkg') || '').trim().toLowerCase();
  if (!pkgKey) {
    const pathMatch = url.pathname.match(/\/masterbrain\/download\/([^/]+)/i);
    if (pathMatch) pkgKey = pathMatch[1].toLowerCase();
  }

  const entry = PACKAGES[pkgKey];
  if (!entry) {
    return new Response(JSON.stringify({ error: 'Unknown package key', available: Object.keys(PACKAGES) }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Optional explicit mirror redirect when user chooses Google Drive mirror
  if (url.searchParams.get('mirror') === 'drive') {
    return Response.redirect(buildDriveUrl(entry.fileId), 302);
  }

  const forwardHeaders = new Headers();
  forwardHeaders.set('User-Agent', 'MASTERBRAIN-Edge-Downloader/2.1');
  const range = req.headers.get('range');
  if (range) forwardHeaders.set('Range', range);
  const ifRange = req.headers.get('if-range');
  if (ifRange) forwardHeaders.set('If-Range', ifRange);

  try {
    const upstream = await fetchDriveBinary(entry.fileId, req.method, forwardHeaders);
    const upCt = (upstream.headers.get('content-type') || '').toLowerCase();
    if (!upstream.ok || upCt.includes('text/html')) {
      // Graceful fallback redirect if Google Drive temporarily rate-limits the edge POP
      return Response.redirect(buildDriveUrl(entry.fileId), 302);
    }

    const outHeaders = new Headers();
    const disp = (upstream.headers.get('content-disposition') || '').trim();
    if (disp && /filename=/i.test(disp)) {
      if (/^attachment/i.test(disp)) {
        outHeaders.set('Content-Disposition', disp);
      } else if (/^inline/i.test(disp)) {
        outHeaders.set('Content-Disposition', disp.replace(/^inline/i, 'attachment'));
      } else {
        outHeaders.set('Content-Disposition', `attachment; ${disp}`);
      }
    } else {
      outHeaders.set('Content-Disposition', `attachment; filename="${entry.fallbackName}"`);
    }
    outHeaders.set('Content-Type', 'application/octet-stream');
    outHeaders.set('X-Content-Type-Options', 'nosniff');
    outHeaders.set('X-MASTERBRAIN-Proxy', 'edge-direct');
    outHeaders.set('Cache-Control', 'no-store, max-age=0');
    outHeaders.set('Access-Control-Allow-Origin', '*');

    for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const v = upstream.headers.get(h);
      if (v) outHeaders.set(h, v);
    }
    if (!outHeaders.has('accept-ranges')) {
      outHeaders.set('Accept-Ranges', 'bytes');
    }

    return new Response(req.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch {
    return Response.redirect(buildDriveUrl(entry.fileId), 302);
  }
}
