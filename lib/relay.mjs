import { Readable } from 'node:stream';
import { errors } from './errors.mjs';
import { isSafeMediaUrl, rewriteManifest } from './manifest.mjs';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SEGMENT_EXTENSIONS = new Set(['ts', 'm4s', 'mp4', 'aac', 'm4a', 'key']);

function assertMediaTarget(url) {
  if (!isSafeMediaUrl(url)) throw errors.upstreamFailure('The media URL is not a public HTTPS host.');
}

function extensionFor(upstreamUrl, kind) {
  if (kind === 'manifest' || kind === 'audio') return '.m3u8';
  if (kind === 'subtitle') return '.vtt';
  try {
    const match = /\.([a-z0-9]{2,5})$/i.exec(new URL(upstreamUrl).pathname);
    if (match && SEGMENT_EXTENSIONS.has(match[1].toLowerCase())) return `.${match[1].toLowerCase()}`;
  } catch {
    // fall through
  }
  return '.ts';
}

function upstreamKind(kind) {
  if (kind === 'manifest' || kind === 'audio') return 'manifest';
  if (kind === 'subtitle') return 'subtitle';
  return 'segment';
}

function segmentType(upstreamUrl) {
  try {
    const path = new URL(upstreamUrl).pathname.toLowerCase();
    if (/\.(m4s|mp4)$/.test(path)) return 'video/mp4';
    if (/\.(m4a|aac)$/.test(path)) return 'audio/mp4';
  } catch {
    // fall through
  }
  return 'video/mp2t';
}

export function createRelay({ codec, timeoutMs = 60_000, maxManifestBytes = 8 * 1024 * 1024 }) {
  function urlFor(upstreamUrl, kind = 'segment') {
    return `/stream/${codec.encode(upstreamUrl, upstreamKind(kind))}${extensionFor(upstreamUrl, kind)}`;
  }

  async function upstream(url, { range, method = 'GET' } = {}) {
    assertMediaTarget(url);
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          'user-agent': USER_AGENT,
          accept: '*/*',
          'accept-language': 'en-US,en;q=0.9',
          referer: 'https://megaplay.buzz/',
          origin: 'https://megaplay.buzz',
          ...(range ? { range } : {}),
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw errors.timeout('The media CDN timed out.');
      }
      throw errors.upstreamFailure('The media CDN request failed.');
    }

    const finalUrl = new URL(response.url || url);
    assertMediaTarget(finalUrl);
    if (response.status >= 400) {
      throw errors.upstreamFailure(`The media CDN returned HTTP ${response.status}.`);
    }
    return { response, finalUrl };
  }

  async function serveManifest(res, url, kind) {
    const { response, finalUrl } = await upstream(url, { method: 'GET' });
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > maxManifestBytes) {
      throw errors.upstreamFailure('The media manifest was larger than the allowed limit.');
    }
    const text = await response.text();
    if (text.length > maxManifestBytes) {
      throw errors.upstreamFailure('The media manifest was larger than the allowed limit.');
    }

    const rewritten =
      kind === 'subtitle' ? text : rewriteManifest(text, finalUrl, urlFor, 'segment');

    res.writeHead(200, {
      'content-type':
        kind === 'subtitle'
          ? 'text/vtt; charset=utf-8'
          : 'application/vnd.apple.mpegurl; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
    });
    res.end(rewritten);
  }

  async function serveSegment(req, res, url) {
    const { response, finalUrl } = await upstream(url, {
      range: req.headers.range,
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
    });

    const headers = {
      'content-type': segmentType(finalUrl.href),
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'content-length, content-range, accept-ranges',
      'x-content-type-options': 'nosniff',
      'accept-ranges': response.headers.get('accept-ranges') || 'bytes',
    };
    for (const name of ['content-length', 'content-range']) {
      const value = response.headers.get(name);
      if (value) headers[name] = value;
    }

    res.writeHead(response.status, headers);
    if (req.method === 'HEAD' || !response.body) {
      res.end();
      return;
    }
    Readable.fromWeb(response.body).pipe(res);
    res.on('close', () => {
      response.body?.cancel?.().catch(() => {});
    });
  }

  async function serve(req, res, token) {
    const decoded = codec.decode(token);
    if (!decoded) throw errors.relayLinkExpired();

    const url = new URL(decoded.url);
    assertMediaTarget(url);

    if (decoded.kind === 'manifest' || decoded.kind === 'audio') {
      await serveManifest(res, url, decoded.kind === 'audio' ? 'audio' : 'manifest');
      return;
    }
    if (decoded.kind === 'subtitle') {
      await serveManifest(res, url, 'subtitle');
      return;
    }
    await serveSegment(req, res, url);
  }

  return { urlFor, serve };
}
