
import { getSeries, getTrending, resolveEpisode, searchTitles } from '../lib/koto-core.mjs';
import { isSafeMediaUrl, rewriteManifestAsync } from '../lib/manifest.mjs';

const TTL_MS = 60 * 60 * 1000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SEGMENT_EXTENSIONS = new Set(['ts', 'm4s', 'mp4', 'aac', 'm4a', 'key']);

const errorCodes = {
  INVALID_INPUT: 400,
  INVALID_JSON: 400,
  UNSUPPORTED_MEDIA_TYPE: 415,
  PAYLOAD_TOO_LARGE: 413,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  EPISODE_NOT_FOUND: 404,
  NO_HLS_SOURCE: 404,
  LANGUAGE_UNAVAILABLE: 409,
  SERVER_UNAVAILABLE: 409,
  RATE_LIMITED: 429,
  RELAY_LINK_EXPIRED: 410,
  UPSTREAM_FAILURE: 502,
  TIMEOUT: 504,
};

function apiError(code, message) {
  return { code, message, status: errorCodes[code] ?? 500 };
}

function getRelaySecret(env) {
  const secret = env?.RELAY_SECRET;

  if (typeof secret !== 'string' || secret.length < 32) {
    throw apiError(
      'SERVER_UNAVAILABLE',
      'Relay signing secret is not configured.',
    );
  }

  return secret;
}

function json(status, payload, headers = {}) {
  return new Response(`${JSON.stringify(payload)}\n`, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

function errorResponse(error) {
  const code =
    typeof error?.code === 'string' && errorCodes[error.code]
      ? error.code
      : 'INTERNAL_ERROR';

  const status = errorCodes[code] ?? 500;

  return json(status, {
    error: {
      code,
      message: status === 500 ? 'Unexpected server error.' : error.message,
    },
  });
}

function base64UrlEncode(bytes) {
  let binary = '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

  for (let index = 0; index < view.length; index += 1) {
    binary += String.fromCharCode(view[index]);
  }

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecode(value) {
  let text = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const remainder = text.length % 4;

  if (remainder) text += '='.repeat(4 - remainder);

  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

async function sign(payload, secret) {
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  return base64UrlEncode(
    await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(payload)),
  );
}

function equalConstant(a, b) {
  if (a.length !== b.length) return false;

  let result = 0;

  for (let index = 0; index < a.length; index += 1) {
    result |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }

  return result === 0;
}

async function encode(value, secret, kind = 'segment') {
  const payload = base64UrlEncode(
    encoder.encode(
      JSON.stringify({
        v: value,
        e: Date.now() + TTL_MS,
        k: kind,
      }),
    ),
  );

  return `${payload}.${(await sign(payload, secret)).slice(0, 22)}`;
}

async function decode(token, secret) {
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > 8192
  ) {
    return null;
  }

  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;

  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = (await sign(payload, secret)).slice(0, 22);

  if (!equalConstant(signature, expected)) return null;

  let data;

  try {
    data = JSON.parse(decoder.decode(base64UrlDecode(payload)));
  } catch {
    return null;
  }

  if (
    !data ||
    typeof data.v !== 'string' ||
    !Number.isFinite(data.e) ||
    data.e < Date.now()
  ) {
    return null;
  }

  const kind = ['manifest', 'segment', 'subtitle', 'audio'].includes(data.k)
    ? data.k
    : 'segment';

  return { url: data.v, kind };
}

function extensionFor(upstreamUrl, kind) {
  if (kind === 'manifest' || kind === 'audio') return '.m3u8';
  if (kind === 'subtitle') return '.vtt';

  try {
    const match = /\.([a-z0-9]{2,5})$/i.exec(
      new URL(upstreamUrl).pathname,
    );

    if (match && SEGMENT_EXTENSIONS.has(match[1].toLowerCase())) {
      return `.${match[1].toLowerCase()}`;
    }
  } catch {
    // Use the TS fallback.
  }

  return '.ts';
}

function upstreamKind(kind) {
  return kind === 'audio' ? 'manifest' : kind;
}

async function relayUrl(upstreamUrl, kind = 'segment', secret) {
  return `/stream/${await encode(
    upstreamUrl,
    secret,
    upstreamKind(kind),
  )}${extensionFor(upstreamUrl, kind)}`;
}

function segmentType(upstreamUrl) {
  try {
    const path = new URL(upstreamUrl).pathname.toLowerCase();

    if (/\.(m4s|mp4)$/.test(path)) return 'video/mp4';
    if (/\.(m4a|aac)$/.test(path)) return 'audio/mp4';
  } catch {
    // Use the TS fallback.
  }

  return 'video/mp2t';
}

async function applyRelay(result, secret) {
  const sources = await Promise.all(
    (result.sources ?? []).map(async (source) => ({
      ...source,
      relay_url: await relayUrl(source.url, 'manifest', secret),

      variants: await Promise.all(
        (source.variants ?? []).map(async (variant) => ({
          ...variant,
          relay_url: await relayUrl(variant.url, 'manifest', secret),
        })),
      ),

      subtitles: await Promise.all(
        (source.subtitles ?? []).map(async (subtitle) => ({
          ...subtitle,
          relay_url: await relayUrl(subtitle.url, 'subtitle', secret),
        })),
      ),

      audio: await Promise.all(
        (source.audio ?? []).map(async (track) => ({
          ...track,
          relay_url: await relayUrl(track.url, 'audio', secret),
        })),
      ),
    })),
  );

  return { ...result, sources };
}

async function fetchMedia(url, range, method = 'GET') {
  if (!isSafeMediaUrl(url)) {
    throw apiError(
      'UPSTREAM_FAILURE',
      'The media URL is not a public HTTPS host.',
    );
  }

  let response;

  try {
    response = await fetch(url, {
      method,
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: '*/*',
        'accept-language': 'en-US,en;q=0.9',
        referer: 'https://megaplay.buzz/',
        origin: 'https://megaplay.buzz',
        ...(range ? { range } : {}),
      },
      redirect: 'follow',
    });
  } catch {
    throw apiError('UPSTREAM_FAILURE', 'The media CDN request failed.');
  }

  if (!isSafeMediaUrl(new URL(response.url || url))) {
    throw apiError(
      'UPSTREAM_FAILURE',
      'The media CDN redirected to an unsafe host.',
    );
  }

  if (response.status >= 400) {
    throw apiError(
      'UPSTREAM_FAILURE',
      `The media CDN returned HTTP ${response.status}.`,
    );
  }

  return response;
}

async function serveStream(request, token, secret) {
  const saved = await decode(token, secret);

  if (!saved) {
    throw apiError(
      'RELAY_LINK_EXPIRED',
      'This playback link expired. Resolve the episode again.',
    );
  }

  const upstream = new URL(saved.url);

  if (
    saved.kind === 'manifest' ||
    saved.kind === 'audio' ||
    saved.kind === 'subtitle'
  ) {
    const response = await fetchMedia(upstream.href, null, 'GET');
    const text = await response.text();

    if (text.length > 8 * 1024 * 1024) {
      throw apiError('UPSTREAM_FAILURE', 'The manifest was too large.');
    }

    if (saved.kind === 'subtitle') {
      return new Response(text, {
        status: 200,
        headers: {
          'content-type': 'text/vtt; charset=utf-8',
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    const rewritten = await rewriteManifestAsync(
      text,
      new URL(response.url || upstream.href),
      (url, kind) => relayUrl(url, kind, secret),
      'segment',
    );

    return new Response(rewritten, {
      status: 200,
      headers: {
        'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  const response = await fetchMedia(
    upstream.href,
    request.headers.get('range'),
    request.method,
  );

  const headers = new Headers({
    'content-type': segmentType(response.url || upstream.href),
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-expose-headers':
      'content-length, content-range, accept-ranges',
    'x-content-type-options': 'nosniff',
    'accept-ranges': response.headers.get('accept-ranges') || 'bytes',
  });

  for (const name of ['content-length', 'content-range']) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }

  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: response.status,
    headers,
  });
}

async function parseJsonBody(request) {
  const contentType = (
    request.headers.get('content-type') ?? ''
  ).toLowerCase();

  if (contentType && !contentType.includes('json')) {
    throw apiError('UNSUPPORTED_MEDIA_TYPE', 'Send application/json.');
  }

  const length = Number(request.headers.get('content-length'));

  if (Number.isFinite(length) && length > 16 * 1024) {
    throw apiError(
      'PAYLOAD_TOO_LARGE',
      'Request bodies are limited to 16 KiB.',
    );
  }

  const text = await request.text();

  if (text.length > 16 * 1024) {
    throw apiError(
      'PAYLOAD_TOO_LARGE',
      'Request bodies are limited to 16 KiB.',
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw apiError('INVALID_JSON', 'The request body must be valid JSON.');
  }
}

const buckets = new Map();

function rateLimited(request) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const now = Date.now();
  let bucket = buckets.get(ip);

  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 60_000 };
    buckets.set(ip, bucket);
  }

  bucket.count += 1;

  if (buckets.size > 5000) {
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }

  return bucket.count > 240;
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
        'access-control-allow-headers': 'content-type, range',
        'access-control-max-age': '86400',
      },
    });
  }

  // TEMPORARY DIAGNOSTIC ENDPOINT.
  // Reports secret availability without revealing its value.
  if (path === '/debug-secret') {
    const secret = env?.RELAY_SECRET;

    return json(200, {
      hasSecret: typeof secret === 'string',
      secretLength: typeof secret === 'string' ? secret.length : 0,
      validLength:
        typeof secret === 'string' && secret.length >= 32,
    });
  }

  if (path === '/health') {
    return json(200, {
      ok: true,
      service: 'kotoplay-hls-api',
      version: 1,
      runtime: 'worker',
    });
  }

  if (path === '/providers') {
    return json(200, {
      providers: [
        {
          id: 'kotoplay',
          name: 'KotoPlay',
          kind: 'anime',
          default: true,
          hosts: ['kotoplay.to', 'www.kotoplay.to'],
          capabilities: ['search', 'trending', 'series', 'resolve'],
        },
      ],
      default: 'kotoplay',
    });
  }

  if (path === '/metrics') {
    return json(200, {
      runtime: 'worker',
      buckets: buckets.size,
    });
  }

  if (path === '/trending') {
    if (request.method !== 'GET') {
      return json(405, {
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Use GET.',
        },
      });
    }

    const page = Number.parseInt(
      url.searchParams.get('page') || '1',
      10,
    );

    return json(200, await getTrending(page));
  }

  if (path === '/search') {
    if (request.method !== 'GET') {
      return json(405, {
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Use GET.',
        },
      });
    }

    return json(
      200,
      await searchTitles(url.searchParams.get('q') ?? ''),
    );
  }

  const seriesMatch = /^\/series\/([^/]+)$/.exec(path);

  if (seriesMatch) {
    if (request.method !== 'GET') {
      return json(405, {
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Use GET.',
        },
      });
    }

    return json(
      200,
      await getSeries(decodeURIComponent(seriesMatch[1])),
    );
  }

  if (path === '/sources') {
    if (request.method !== 'POST') {
      return json(405, {
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Use POST.',
        },
      });
    }

    if (rateLimited(request)) {
      return json(
        429,
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Slow down.',
          },
        },
        { 'retry-after': '60' },
      );
    }

    const secret = getRelaySecret(env);
    const payload = await parseJsonBody(request);

    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      throw apiError('INVALID_INPUT', 'The body must be a JSON object.');
    }

    if (typeof payload.episode_url !== 'string') {
      throw apiError(
        'INVALID_INPUT',
        '"episode_url" must be a string.',
      );
    }

    const lang = payload.lang ?? 'sub';

    if (lang !== 'sub' && lang !== 'dub') {
      throw apiError(
        'INVALID_INPUT',
        '"lang" must be "sub" or "dub".',
      );
    }

    if ((payload.server ?? 'default') !== 'default') {
      throw apiError(
        'INVALID_INPUT',
        '"server" must be "default" for KotoPlay.',
      );
    }

    const result = await resolveEpisode(payload.episode_url, {
      lang,
      server: 'default',
    });

    return json(200, await applyRelay(result, secret));
  }

  const streamMatch =
    /^\/stream\/([^/]+?)(?:\.(?:m3u8|vtt|ts|m4s|mp4|aac|m4a|key))?$/.exec(
      path,
    );

  if (streamMatch) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json(405, {
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Use GET.',
        },
      });
    }

    const secret = getRelaySecret(env);

    return serveStream(request, streamMatch[1], secret);
  }

  if (env?.ASSETS) {
    return env.ASSETS.fetch(request);
  }

  throw apiError('NOT_FOUND', 'No route matches this path.');
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      return errorResponse(error);
    }
  },
};
