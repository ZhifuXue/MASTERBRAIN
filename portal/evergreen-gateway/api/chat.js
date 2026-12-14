export const config = {
  runtime: 'edge',
};

const WORKER_ORIGIN = 'https://evergreen-8b.jueshixiaotiancai.workers.dev';
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
};

const GREETING_RE =
  /^(哈喽|你好|您好|hi|hello|hey|在吗|早安|晚安|谢谢|感谢|ok|okk|好的)[！!。.~～\s]*$/i;
const TOOL_LOOP_RE = /^(<tool_result>|\[tool_result\]|工具执行结果[:：])/i;
const AUTO_QA_RE =
  /最新|今天|今日|昨天|今年|近期|最近|刚刚|实时|新闻|动态|热点|价格|金价|股价|汇率|市值|天气|比分|排名|版本|发布|官网|是谁|哪年|哪一年|哪里|在哪|多少钱|是多少|什么是|是什么|为什么|怎么回事|区别是什么|原理|查一下|搜一下|搜索|检索|\b(who is|what is|when did|where is|how much|latest|news|release|price|version)\b/i;

function stripTags(raw) {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEdgeTopicQuery(rawQuery) {
  const clauses = String(rawQuery || '')
    .split(/(?<=[？?！!。\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const core =
    clauses.find((c) => /[？?]/.test(c)) ||
    clauses.find((c) => !/^(请结合|请根据|请用|请列|简要|顺便|并标明|注意|要求)/.test(c)) ||
    clauses[0] ||
    '';
  const cleaned = core
    .replace(/[？?！!。，,、；;：:（）()【】\[\]《》"'`]/g, ' ')
    .replace(
      /(请问|帮我|麻烦|告诉我|查一下|搜一下|搜索一下|介绍一下|总结一下|解释一下|分析一下|有哪些|有什么亮点|有什么区别|有什么|是什么|什么是|怎么回事|怎么样|为什么|如何|怎么|最新新闻动态|最新新闻|新闻动态|最新动态|最新消息|最新价格|最新|今天|今日|昨天|今年|近期|最近|现在|目前|实时|新闻|动态|热点|消息|领域|方面|相关|多少钱|是多少|多少|是谁|在哪|哪里|哪一年|哪年|什么时候|吗|呢|啊|吧|呀)/g,
      ' ',
    )
    .replace(/([\u4e00-\u9fff]{2,})[的与和及]([\u4e00-\u9fff]{2,})/g, '$1 $2')
    .replace(/(^|\s)[的用写帮请给让把和与在从对向](\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
  return (tokens.slice(0, 4).join(' ') || core).slice(0, 44);
}

async function fetchGoogleNewsEdge(topic, locale) {
  try {
    const res = await fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&${locale}`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          Accept: 'application/rss+xml, application/xml, text/xml',
        },
        signal: AbortSignal.timeout(2400),
      },
    );
    if (!res.ok) return [];
    const xml = await res.text();
    const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
    const out = [];
    for (const b of blocks.slice(0, 4)) {
      const title = stripTags((b.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]);
      const url = stripTags((b.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]);
      const pub = stripTags((b.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1]);
      const src = stripTags((b.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1]);
      if (!title || !url.startsWith('http')) continue;
      out.push({
        title,
        url,
        snippet: [src, pub].filter(Boolean).join(' · '),
        source: 'google_news',
        publishedAt: pub || undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchBingRssEdge(topic) {
  try {
    const res = await fetch(
      `https://www.bing.com/search?q=${encodeURIComponent(topic)}&format=rss`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          Accept: 'application/rss+xml, application/xml, text/xml',
        },
        signal: AbortSignal.timeout(2400),
      },
    );
    if (!res.ok) return [];
    const xml = await res.text();
    if (!xml.includes('<item>')) return [];
    const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
    const out = [];
    for (const b of blocks.slice(0, 4)) {
      const title = stripTags((b.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]);
      const url = stripTags((b.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]);
      const desc = stripTags((b.match(/<description>([\s\S]*?)<\/description>/i) || [])[1]);
      if (!title || !url.startsWith('http')) continue;
      out.push({ title, url, snippet: desc.slice(0, 340), source: 'bing' });
    }
    return out;
  } catch {
    return [];
  }
}

async function presearchOnVercelEdge(rawBody) {
  try {
    const parsed = JSON.parse(rawBody);
    const msgs = Array.isArray(parsed?.messages) ? parsed.messages : [];
    const lastUser = [...msgs].reverse().find((m) => m?.role === 'user' && typeof m?.content === 'string');
    const rawQ = String(lastUser?.content || '').trim();
    if (!rawQ || GREETING_RE.test(rawQ) || TOOL_LOOP_RE.test(rawQ)) return rawBody;
    const q = rawQ.replace(/```[\s\S]*?```/g, ' ').trim();
    const shouldSearch = parsed.enable_search !== false;
    if (!shouldSearch || !q || q.length > 800) return rawBody;

    const topic = extractEdgeTopicQuery(q);
    if (!topic || topic.length < 2) return rawBody;

    const hasCjk = /[\u4e00-\u9fff]/.test(q);
    const [n1, n2, bing] = await Promise.all([
      fetchGoogleNewsEdge(topic, hasCjk ? 'hl=zh-HK&gl=HK&ceid=HK:zh-Hant' : 'hl=en-US&gl=US&ceid=US:en'),
      hasCjk ? fetchGoogleNewsEdge(topic, 'hl=zh-TW&gl=TW&ceid=TW:zh-Hant') : Promise.resolve([]),
      fetchBingRssEdge(topic),
    ]);
    const hits = [...n1, ...n2, ...bing].slice(0, 8);
    if (hits.length === 0) return rawBody;

    parsed.edge_search_hits = hits;
    return JSON.stringify(parsed);
  } catch {
    return rawBody;
  }
}

function prependMetaSse(upstreamStream, completionId, created, model, evergreenMeta) {
  const encoder = new TextEncoder();
  const headChunk = {
    id: completionId,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
    evergreen_meta: evergreenMeta,
  };
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(headChunk)}\n\n`));
      const reader = upstreamStream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  }

  const rawBody = await req.text();
  const enrichedBody = await presearchOnVercelEdge(rawBody);
  const authHeader = req.headers.get('authorization') || '';

  const workerHeaders = {
    'Content-Type': 'application/json',
    'X-Vercel-Edge-Capable': '1',
  };
  if (authHeader) workerHeaders['Authorization'] = authHeader;

  const firstRes = await fetch(`${WORKER_ORIGIN}/v1/chat/completions`, {
    method: 'POST',
    headers: workerHeaders,
    body: enrichedBody,
  });

  if (firstRes.headers.get('x-evergreen-colab-handoff') !== '1') {
    return new Response(firstRes.body, {
      status: firstRes.status,
      headers: firstRes.headers,
    });
  }

  const handoff = await firstRes.json();
  const colabUrl = String(handoff.colabUrl || '');
  let validTunnel = false;
  try {
    const u = new URL(colabUrl);
    validTunnel = u.protocol === 'https:' && u.hostname.endsWith('.trycloudflare.com');
  } catch {
    validTunnel = false;
  }

  if (validTunnel) {
    try {
      const colabRes = await fetch(colabUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: handoff.payload?.stream ? 'text/event-stream' : 'application/json',
        },
        body: JSON.stringify(handoff.payload),
      });

      if (colabRes.ok) {
        const meta = handoff.evergreenMeta;
        const extraHeaders = {
          ...CORS_HEADERS,
          'X-Evergreen-Backend': 'colab',
          'X-Evergreen-Model': meta.model,
        };

        if (handoff.payload?.stream && colabRes.body) {
          const sse = prependMetaSse(
            colabRes.body,
            handoff.completionId,
            handoff.created,
            meta.model,
            meta,
          );
          return new Response(sse, {
            status: 200,
            headers: {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
              ...extraHeaders,
            },
          });
        }

        const data = await colabRes.json();
        return new Response(
          JSON.stringify({
            ...data,
            id: data.id || handoff.completionId,
            evergreen_meta: meta,
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
          },
        );
      }
    } catch {
      // Fall through to Worker fallback
    }
  }

  // Seamless fallback to Cloudflare single flagship model if Colab tunnel disconnected
  const fallbackRes = await fetch(`${WORKER_ORIGIN}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...workerHeaders, 'X-Skip-Colab': '1' },
    body: enrichedBody,
  });
  return new Response(fallbackRes.body, {
    status: fallbackRes.status,
    headers: fallbackRes.headers,
  });
}
