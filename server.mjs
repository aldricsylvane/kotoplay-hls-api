#!/usr/bin/env node
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createTokenCodec } from './lib/tokens.mjs';
import { createTtlCache } from './lib/cache.mjs';
import { createRateLimiter, createSemaphore, withRetry } from './lib/limit.mjs';
import { createRelay } from './lib/relay.mjs';
import { ApiError, errors, errorPayload } from './lib/errors.mjs';
import { getSeries, getTrending, resolveEpisode, searchTitles } from './lib/koto-core.mjs';

const MAX_BODY_BYTES = 16 * 1024;
const ERROR_STATUS = {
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
const STATIC_ROOT = new URL('./public/', import.meta.url);
const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/player.js', { file: 'player.js', type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/vendor/hls.min.js', { file: 'vendor/hls.min.js', type: 'text/javascript; charset=utf-8' }],
]);
const staticCache = new Map();

function clientKey(req, trustProxy) {
  const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
  return forwarded || req.socket.remoteAddress || 'unknown';
}

function sendJson(res, status, payload, extra = {}) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'x-content-type-options': 'nosniff',
    ...extra,
  });
  res.end(body);
}

function methodNotAllowed(res, allow) {
  sendJson(res, 405, errorPayload(errors.methodNotAllowed(`Use ${allow} for this route.`)), {
    allow,
  });
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(errors.payloadTooLarge(`Request bodies are limited to ${MAX_BODY_BYTES} bytes.`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => reject(errors.invalidInput('The request body could not be read.')));
  });
}

async function readStatic(file) {
  if (staticCache.has(file)) return staticCache.get(file);
  const content = await readFile(new URL(file, STATIC_ROOT));
  staticCache.set(file, content);
  return content;
}

async function serveStatic(req, res, entry) {
  const content = await readStatic(entry.file);
  res.writeHead(200, {
    'content-type': entry.type,
    'content-length': content.length,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(content);
}

function applyRelay(result, relay) {
  return {
    ...result,
    sources: result.sources.map((source) => ({
      ...source,
      relay_url: relay.urlFor(source.url, 'manifest'),
      variants: (source.variants ?? []).map((variant) => ({
        ...variant,
        relay_url: relay.urlFor(variant.url, 'manifest'),
      })),
      subtitles: (source.subtitles ?? []).map((subtitle) => ({
        ...subtitle,
        relay_url: relay.urlFor(subtitle.url, 'subtitle'),
      })),
      audio: (source.audio ?? []).map((track) => ({
        ...track,
        relay_url: relay.urlFor(track.url, 'audio'),
      })),
    })),
  };
}

export function createApp({
  relaySecret,
  tokenTtlMs = 60 * 60 * 1000,
  rateLimits = {},
  upstreamConcurrency = 8,
  relayConcurrency = 32,
  trustProxy = false,
  search = searchTitles,
  series = getSeries,
  trending = getTrending,
  resolve = resolveEpisode,
} = {}) {
  const codec = createTokenCodec({
    secret: relaySecret ?? randomBytes(32),
    ttlMs: tokenTtlMs,
  });
  const relay = createRelay({ codec, timeoutMs: 60_000 });
  const sourceCache = createTtlCache({ ttlMs: 30_000, maxEntries: 250 });
  const searchCache = createTtlCache({ ttlMs: 45_000, maxEntries: 250 });
  const trendingCache = createTtlCache({ ttlMs: 45_000, maxEntries: 40 });
  const upstreamSlots = createSemaphore(upstreamConcurrency);
  const relaySlots = createSemaphore(relayConcurrency);
  const limits = {
    search: createRateLimiter({ limit: rateLimits.search ?? 120 }),
    trending: createRateLimiter({ limit: rateLimits.trending ?? 120 }),
    series: createRateLimiter({ limit: rateLimits.series ?? 240 }),
    sources: createRateLimiter({ limit: rateLimits.sources ?? 120 }),
    relay: createRateLimiter({ limit: rateLimits.relay ?? 1800 }),
  };
  const counters = Object.create(null);
  const startedAt = Date.now();

  function count(name) {
    counters[name] = (counters[name] ?? 0) + 1;
  }

  function enforce(req, res, limiter) {
    const result = limiter(clientKey(req, trustProxy));
    if (result.allowed) return true;
    count('rate_limited');
    sendJson(res, 429, errorPayload(errors.rateLimited(`Retry after ${result.retryAfter} seconds.`)), {
      'retry-after': String(result.retryAfter),
    });
    return false;
  }

  async function handleSources(req, res) {
    if (!enforce(req, res, limits.sources)) return;

    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    if (contentType && !contentType.includes('json')) throw errors.unsupportedMediaType();

    const raw = await parseBody(req);
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw errors.invalidJson();
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw errors.invalidInput('The request body must be a JSON object.');
    }
    if (typeof payload.episode_url !== 'string') {
      throw errors.invalidInput('"episode_url" must be a string.');
    }
    const lang = payload.lang ?? 'sub';
    if (lang !== 'sub' && lang !== 'dub') {
      throw errors.invalidInput('"lang" must be "sub" or "dub".');
    }
    const server = payload.server ?? 'default';
    if (server !== 'default') {
      throw errors.invalidInput('"server" must be "default" for KotoPlay.');
    }

    const key = `${payload.episode_url}\u0000${lang}\u0000${server}`;
    const started = performance.now();
    const { value, cached } = await sourceCache.wrap(key, () =>
      upstreamSlots.run(() =>
        withRetry(() => resolve(payload.episode_url, { lang, server }), { attempts: 2 }),
      ),
    );

    count(cached ? 'sources_cache_hit' : 'sources_lookup');
    sendJson(res, 200, applyRelay(value, relay), {
      'x-cache': cached ? 'HIT' : 'MISS',
      'server-timing': `lookup;dur=${(performance.now() - started).toFixed(1)}`,
    });
  }

  async function handleSearch(req, res, url) {
    if (!enforce(req, res, limits.search)) return;
    const query = String(url.searchParams.get('q') ?? '').trim();
    if (query.length < 2) throw errors.invalidInput('"q" must be at least two characters.');
    const { value } = await searchCache.wrap(query.toLowerCase(), () =>
      upstreamSlots.run(() => withRetry(() => search(query), { attempts: 2 })),
    );
    count('search_requests');
    sendJson(res, 200, value);
  }

  async function handleTrending(req, res) {
    if (!enforce(req, res, limits.trending)) return;
    const page = Number.parseInt(new URL(req.url ?? '/', 'http://localhost').searchParams.get('page') || '1', 10);
    const { value } = await trendingCache.wrap(String(page), () =>
      upstreamSlots.run(() => withRetry(() => trending(page), { attempts: 2 })),
    );
    count('trending_requests');
    sendJson(res, 200, value);
  }

  async function handleSeries(req, res, routeId) {
    if (!enforce(req, res, limits.series)) return;
    const value = await upstreamSlots.run(() =>
      withRetry(() => series(decodeURIComponent(routeId)), { attempts: 2 }),
    );
    count('series_requests');
    sendJson(res, 200, value);
  }

  async function handleStream(req, res, token) {
    if (!enforce(req, res, limits.relay)) return;
    count('relay_requests');
    await relaySlots.run(() => relay.serve(req, res, token));
  }

  const handler = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const { pathname } = url;

    (async () => {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
          'access-control-allow-headers': 'content-type, range',
          'access-control-max-age': '86400',
        });
        res.end();
        return;
      }

      const staticEntry = STATIC_FILES.get(pathname);
      if (staticEntry) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, 'GET');
        await serveStatic(req, res, staticEntry);
        return;
      }

      if (pathname === '/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, 'GET');
        sendJson(res, 200, {
          ok: true,
          service: 'kotoplay-hls-api',
          version: 1,
          uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
        });
        return;
      }

      if (pathname === '/providers') {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        sendJson(res, 200, {
          providers: [
            {
              id: 'kotoplay',
              name: 'KotoPlay',
              kind: 'anime',
              default: true,
              hosts: ['kotoplay.to', 'www.kotoplay.to'],
              capabilities: ['search', 'series', 'resolve'],
            },
          ],
          default: 'kotoplay',
        });
        return;
      }

      if (pathname === '/metrics') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, 'GET');
        sendJson(res, 200, {
          uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
          counters,
          caches: { sources: sourceCache.size(), search: searchCache.size() },
          concurrency: { upstream: upstreamSlots.active(), relay: relaySlots.active() },
        });
        return;
      }

      if (pathname === '/sources') {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        await handleSources(req, res);
        return;
      }

      if (pathname === '/search') {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        await handleSearch(req, res, url);
        return;
      }

      if (pathname === '/trending') {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        await handleTrending(req, res);
        return;
      }

      const seriesMatch = /^\/series\/([^/]+)$/.exec(pathname);
      if (seriesMatch) {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        await handleSeries(req, res, seriesMatch[1]);
        return;
      }

      const streamMatch = /^\/stream\/([^/]+?)(?:\.(?:m3u8|vtt|ts|m4s|mp4|aac|m4a|key))?$/.exec(
        pathname,
      );
      if (streamMatch) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, 'GET');
        await handleStream(req, res, streamMatch[1]);
        return;
      }

      throw errors.notFound();
    })().catch((error) => {
      if (error instanceof ApiError) {
        sendJson(res, error.status, errorPayload(error));
        return;
      }
      if (typeof error?.code === 'string' && ERROR_STATUS[error.code]) {
        sendJson(res, ERROR_STATUS[error.code], {
          error: { code: error.code, message: error.message },
        });
        return;
      }
      console.error('Unhandled request error:', error);
      sendJson(res, 500, errorPayload(errors.internal()));
    });
  };

  return handler;
}

export function createServer(options) {
  const server = http.createServer(createApp(options));
  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

const isEntrypoint = process.argv[1]
  ? pathToFileURL(process.argv[1]).href === import.meta.url
  : false;

if (isEntrypoint) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number.parseInt(process.env.PORT || '8787', 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Invalid PORT: ${process.env.PORT}`);
    process.exit(1);
  }

  const secret = process.env.RELAY_SECRET || randomBytes(32).toString('base64url');
  const server = createServer({
    relaySecret: secret,
    tokenTtlMs: Number(process.env.RELAY_TTL_SECONDS || 3600) * 1000,
    trustProxy: process.env.TRUST_PROXY === '1',
    rateLimits: {
      search: Number(process.env.RATE_SEARCH_PER_MINUTE || 120),
      trending: Number(process.env.RATE_TRENDING_PER_MINUTE || 120),
      series: Number(process.env.RATE_SERIES_PER_MINUTE || 240),
      sources: Number(process.env.RATE_SOURCES_PER_MINUTE || 120),
      relay: Number(process.env.RATE_RELAY_PER_MINUTE || 1800),
    },
    upstreamConcurrency: Number(process.env.UPSTREAM_CONCURRENCY || 8),
    relayConcurrency: Number(process.env.RELAY_CONCURRENCY || 32),
  });

  server.on('error', (error) => {
    console.error(`Server error: ${error.message}`);
    process.exitCode = 1;
  });

  server.listen(port, host, () => {
    const address = server.address();
    const shown = typeof address === 'object' && address ? address.port : port;
    console.log(`kotoplay-hls-api listening on http://${host}:${shown}`);
    console.log('GET /trending, GET /search?q=, GET /series/:slug, POST /sources, GET /stream/:token');
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export { ApiError };
