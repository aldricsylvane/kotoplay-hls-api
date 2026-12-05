#!/usr/bin/env node
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server.mjs';

const EPISODE = 'https://kotoplay.to/watch/one-piece-odmau/1';

async function startServer() {
  const server = http.createServer(createApp({
    relaySecret: 'live-relay-check-secret',
    trustProxy: false,
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function text(url, headers = {}) {
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200, `GET ${url} returned HTTP ${response.status}`);
  return { text: await response.text(), url: response.url || url };
}

function firstUri(playlist, base) {
  for (const raw of playlist.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    return new URL(line, base).href;
  }
  return null;
}

const app = await startServer();
try {
  const response = await fetch(`${app.base}/sources`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ episode_url: EPISODE, lang: 'sub', server: 'default' }),
  });
  assert.equal(response.status, 200, 'POST /sources failed');
  const payload = await response.json();
  const source = payload.sources?.[0];
  assert.ok(source, 'no source');
  assert.ok(source.relay_url, 'no signed master relay URL');
  assert.ok(source.variants?.[0]?.relay_url, 'no signed variant relay URL');
  assert.ok(source.subtitles?.[0]?.relay_url, 'no signed subtitle relay URL');

  const master = await text(new URL(source.relay_url, app.base));
  assert.match(master.text, /^#EXTM3U/);
  assert.doesNotMatch(master.text, /https:\/\/fetch\./);

  const variantUrl = firstUri(master.text, master.url);
  assert.ok(variantUrl, 'master has no variant URI');
  assert.equal(new URL(variantUrl).origin, new URL(app.base).origin);

  const variant = await text(variantUrl);
  assert.match(variant.text, /^#EXTM3U/);
  assert.match(variant.text, /#EXTINF:/);

  const segmentUrl = firstUri(variant.text, variant.url);
  assert.ok(segmentUrl, 'variant has no segment');
  assert.equal(new URL(segmentUrl).origin, new URL(app.base).origin);

  const segment = await fetch(segmentUrl, { headers: { range: 'bytes=0-187' } });
  assert.equal(segment.status, 206, `range segment returned HTTP ${segment.status}`);
  assert.equal(segment.headers.get('content-type'), 'video/mp2t');
  const bytes = new Uint8Array(await segment.arrayBuffer());
  assert.ok(bytes.length >= 8, 'segment is too small');
  assert.equal(bytes[0], 0x47, 'segment is not MPEG-TS');
  assert.match(segment.headers.get('access-control-allow-origin') ?? '', /\*|\*/);

  const subtitle = await text(new URL(source.subtitles[0].relay_url, app.base));
  assert.match(subtitle.text, /^WEBVTT/);
  assert.match(subtitle.text, /^\d{2}:\d{2}(?::\d{2})?[.,]\d{3} -->/m);

  console.log(
    `PASS signed relay: ${source.variants.length} variant(s), ${source.subtitles.length} subtitle(s), ` +
      `range segment ${bytes.length} bytes, master + variant + WebVTT all relayed`,
  );
} finally {
  await app.close();
}
