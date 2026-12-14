export const config = {
  runtime: 'edge',
};

export default async function handler(req) {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const targetUrl = (req.headers.get('x-colab-target') || '').trim();
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid x-colab-target URL' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Security: strictly restrict relay to *.trycloudflare.com tunnels only
  if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.trycloudflare.com')) {
    return new Response(JSON.stringify({ error: 'Forbidden target host' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const upstream = await fetch(parsed.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': req.headers.get('accept') || 'application/json, text/event-stream',
      },
      body: req.body,
    });

    const respHeaders = new Headers();
    const ct = upstream.headers.get('content-type');
    if (ct) respHeaders.set('Content-Type', ct);
    respHeaders.set('Cache-Control', 'no-cache');

    return new Response(upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
