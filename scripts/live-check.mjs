#!/usr/bin/env node
import assert from 'node:assert/strict';
import { resolveEpisode } from '../lib/koto-core.mjs';
import { parseManifest } from '../lib/manifest.mjs';

const CASES = [
  {
    name: 'One Piece ep. 1 (SUB)',
    url: 'https://kotoplay.to/watch/one-piece-odmau/1',
    lang: 'sub',
  },
  {
    name: 'Frieren ep. 1 (DUB)',
    url: 'https://kotoplay.to/watch/frieren-beyond-journey-s-end-c6fbj/1',
    lang: 'dub',
  },
];

const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  referer: 'https://megaplay.buzz/',
  accept: '*/*',
};

async function fetchText(url) {
  const response = await fetch(url, { headers: BROWSER_HEADERS });
  assert.ok(response.ok, `HTTP ${response.status} for ${url}`);
  return { text: await response.text(), url: response.url || url };
}

function firstSegment(playlist, baseUrl) {
  for (const raw of playlist.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    return new URL(line, baseUrl).href;
  }
  return null;
}

async function verifyCase({ name, url, lang }) {
  const started = Date.now();
  const result = await resolveEpisode(url, { lang });
  const source = result.sources?.[0];
  assert.ok(source, `${name}: no source`);
  assert.match(source.url, /^https:\/\/.+\.m3u8(?:\?|$)/, `${name}: source is not a master playlist`);
  assert.ok(source.variants.length > 0, `${name}: no variants`);
  assert.ok(
    source.variants.some((variant) => variant.verified),
    `${name}: no variant verified`,
  );
  assert.ok(source.subtitles.length > 0, `${name}: no subtitle tracks`);

  const master = await fetchText(source.url);
  const parsed = parseManifest(master.text, master.url);
  assert.equal(parsed.type, 'master', `${name}: master is not a master playlist`);

  const variant = source.variants.find((item) => item.verified) ?? source.variants[0];
  const media = await fetchText(variant.url);
  const parsedMedia = parseManifest(media.text, media.url);
  assert.equal(parsedMedia.type, 'media', `${name}: variant is not a media playlist`);
  const segmentUrl = firstSegment(media.text, media.url);
  assert.ok(segmentUrl, `${name}: variant has no segment`);

  const segmentResponse = await fetch(segmentUrl, {
    headers: { ...BROWSER_HEADERS, range: 'bytes=0-187' },
  });
  assert.ok(
    segmentResponse.status === 200 || segmentResponse.status === 206,
    `${name}: segment HTTP ${segmentResponse.status}`,
  );
  const bytes = new Uint8Array(await segmentResponse.arrayBuffer());
  assert.ok(bytes.length >= 8, `${name}: segment is too small`);
  assert.equal(bytes[0], 0x47, `${name}: segment is not MPEG-TS`);

  const subtitle = await fetchText(source.subtitles[0].url);
  assert.match(subtitle.text, /^WEBVTT/, `${name}: subtitle is not WebVTT`);

  console.log(
    `PASS ${name}: ${source.variants.length} variant(s), ${source.subtitles.length} subtitle(s), ` +
      `segment ${bytes.length} bytes (${segmentResponse.status}), ${Date.now() - started} ms`,
  );
  return { result, segmentUrl };
}

console.log('Live KotoPlay → MegaPlay HLS verification');
for (const item of CASES) await verifyCase(item);
console.log('ALL LIVE CHECKS PASSED');
