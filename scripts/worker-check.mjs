#!/usr/bin/env node
import assert from 'node:assert/strict';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8793').replace(/\/+$/, '');
const EPISODE = 'https://kotoplay.to/watch/one-piece-odmau/1';

async function request(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, options);
  return response;
}

async function json(path, options) {
  const response = await request(path, options);
  assert.equal(response.status, 200, `GET ${path} returned HTTP ${response.status}`);
  return response.json();
}

async function text(url) {
  const response = await fetch(url);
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

async function checkHealth() {
  const payload = await json('/health');
  assert.equal(payload.ok, true, 'health is not ok');
  assert.equal(payload.runtime, 'worker', 'not running on the Worker runtime');
  console.log(`PASS /health (${payload.service} v${payload.version})`);
}

async function checkStaticUi() {
  const home = await request('/');
  assert.equal(home.status, 200, `GET / returned HTTP ${home.status}`);
  const html = await home.text();
  assert.match(html, /<html/i, 'home is not HTML');
  assert.match(html, /kotoplay/i, 'home does not mention KotoPlay');

  const app = await request('/app.js');
  assert.equal(app.status, 200, `GET /app.js returned HTTP ${app.status}`);
  assert.match(app.headers.get('content-type') ?? '', /javascript/i);
  console.log('PASS static UI: index.html + app.js served');
}

async function checkTrending() {
  const payload = await json('/trending');
  const results = payload.results ?? payload.items ?? [];
  assert.ok(Array.isArray(results) && results.length > 0, 'trending is empty');
  console.log(`PASS /trending: ${results.length} item(s)`);
}

async function checkSearch() {
  const payload = await json('/search?q=frieren');
  const results = payload.results ?? payload.items ?? [];
  assert.ok(Array.isArray(results) && results.length > 0, 'search is empty');
  assert.ok(
    results.some((item) => /frieren/i.test(item.title ?? item.name ?? '')),
    'search results do not include Frieren',
  );
  console.log(`PASS /search?q=frieren: ${results.length} item(s)`);
  return results;
}

async function checkSeries(results) {
  const first = results.find((item) => item.routeId);
  assert.ok(first?.routeId, 'search result has no routeId');
  const payload = await json(`/series/${encodeURIComponent(first.routeId)}`);
  assert.ok(payload.title || payload.series, 'series has no title');
  console.log(`PASS /series/${first.routeId}`);
}

async function checkSources() {
  const response = await request('/sources', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ episode_url: EPISODE, lang: 'sub', server: 'default' }),
  });
  assert.equal(response.status, 200, `POST /sources returned HTTP ${response.status}`);
  const payload = await response.json();
  const source = payload.sources?.[0];
  assert.ok(source, 'no source');
  assert.ok(source.relay_url, 'no signed master relay URL');
  assert.ok(source.variants?.[0]?.relay_url, 'no signed variant relay URL');
  assert.ok(source.subtitles?.[0]?.relay_url, 'no signed subtitle relay URL');
  console.log(
    `PASS POST /sources: ${source.variants.length} variant(s), ${source.subtitles.length} subtitle(s)`,
  );
  return source;
}

async function checkRelayChain(source) {
  const master = await text(new URL(source.relay_url, BASE));
  assert.match(master.text, /^#EXTM3U/);
  assert.doesNotMatch(master.text, /https:\/\/fetch\./, 'master leaks the upstream CDN');

  const variantUrl = firstUri(master.text, master.url);
  assert.ok(variantUrl, 'master has no variant URI');
  assert.equal(new URL(variantUrl).origin, new URL(BASE).origin, 'variant is not relayed');

  const variant = await text(variantUrl);
  assert.match(variant.text, /^#EXTM3U/);
  assert.match(variant.text, /#EXTINF:/);
  assert.doesNotMatch(variant.text, /https:\/\/fetch\./, 'variant leaks the upstream CDN');

  const segmentUrl = firstUri(variant.text, variant.url);
  assert.ok(segmentUrl, 'variant has no segment');
  assert.equal(new URL(segmentUrl).origin, new URL(BASE).origin, 'segment is not relayed');

  const segment = await fetch(segmentUrl, { headers: { range: 'bytes=0-187' } });
  assert.equal(segment.status, 206, `range segment returned HTTP ${segment.status}`);
  assert.equal(segment.headers.get('content-type'), 'video/mp2t', 'segment is not TS');
  assert.match(segment.headers.get('access-control-allow-origin') ?? '', /\*/, 'no CORS on segment');
  const bytes = new Uint8Array(await segment.arrayBuffer());
  assert.ok(bytes.length >= 8, 'segment is too small');
  assert.equal(bytes[0], 0x47, 'segment is not MPEG-TS');

  const subtitle = await text(new URL(source.subtitles[0].relay_url, BASE));
  assert.match(subtitle.text, /^WEBVTT/);
  assert.match(subtitle.text, /^\d{2}:\d{2}(?::\d{2})?[.,]\d{3} -->/m);

  console.log(
    `PASS relay chain: master + variant + ${bytes.length}-byte TS range segment + WebVTT subtitles`,
  );
}

async function checkErrors() {
  const invalid = await request('/sources', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(invalid.status, 400, `invalid JSON returned HTTP ${invalid.status}`);

  const wrongMethod = await request('/sources');
  assert.equal(wrongMethod.status, 405, `GET /sources returned HTTP ${wrongMethod.status}`);

  const missing = await request('/definitely-not-a-route');
  assert.equal(missing.status, 404, `unknown route returned HTTP ${missing.status}`);

  const expired = await request('/stream/not-a-real-token.ts');
  assert.ok([410, 404].includes(expired.status), `bad token returned HTTP ${expired.status}`);

  console.log('PASS error handling: 400 invalid JSON, 405 wrong method, 404 unknown route, 410 bad token');
}

console.log(`KotoPlay Worker end-to-end check against ${BASE}`);
await checkHealth();
await checkStaticUi();
await checkTrending();
const results = await checkSearch();
await checkSeries(results);
const source = await checkSources();
await checkRelayChain(source);
await checkErrors();
console.log('ALL WORKER CHECKS PASSED');
