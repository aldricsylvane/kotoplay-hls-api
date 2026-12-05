import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSafeMediaUrl,
  parseManifest,
  rewriteManifest,
  rewriteManifestAsync,
} from '../lib/manifest.mjs';

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="subs/eng.vtt"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Japanese",LANGUAGE="ja",DEFAULT=YES,URI="audio/ja.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3850000,RESOLUTION=1920x1080,CODECS="avc1.640032,mp4a.40.2"
1080/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1540000,RESOLUTION=1280x720
720/index.m3u8
`;

test('parses a master playlist with variants, subtitles and audio', () => {
  const parsed = parseManifest(MASTER, 'https://media.example.com/anime/hash/master.m3u8');
  assert.equal(parsed.type, 'master');
  assert.equal(parsed.variants.length, 2);
  assert.deepEqual(parsed.variants[0], {
    url: 'https://media.example.com/anime/hash/1080/index.m3u8',
    resolution: '1920x1080',
    bandwidth: 3_850_000,
    codecs: 'avc1.640032,mp4a.40.2',
  });
  assert.equal(parsed.subtitles[0].url, 'https://media.example.com/anime/hash/subs/eng.vtt');
  assert.equal(parsed.subtitles[0].lang, 'en');
  assert.equal(parsed.audio[0].url, 'https://media.example.com/anime/hash/audio/ja.m3u8');
});

test('recognizes media playlists and rejects non-HLS documents', () => {
  const media = parseManifest(
    '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg-1.jpg\n',
    'https://media.example.com/a/master.m3u8',
  );
  assert.equal(media.type, 'media');
  assert.equal(media.variants.length, 0);
  assert.throws(
    () => parseManifest('<html>not a manifest</html>', 'https://media.example.com/'),
    /did not return an HLS manifest/,
  );
});

test('rewrites nested URIs with a callback and preserves attributes', () => {
  const encode = (url, kind) => `https://relay.example/stream/${encodeURIComponent(url)}.${kind === 'segment' ? 'ts' : 'm3u8'}`;
  const rewritten = rewriteManifest(
    MASTER,
    'https://media.example.com/anime/hash/master.m3u8',
    encode,
  );
  assert.match(rewritten, /URI="https:\/\/relay\.example\/stream\/https%3A%2F%2Fmedia\.example\.com%2Fanime%2Fhash%2Fsubs%2Feng\.vtt\.m3u8"/);
  assert.match(rewritten, /https:\/\/relay\.example\/stream\/https%3A%2F%2Fmedia\.example\.com%2Fanime%2Fhash%2F1080%2Findex\.m3u8\.m3u8/);
});

test('async rewriting resolves every token without [object Promise]', async () => {
  const encode = async (url, kind) => `/stream/${Buffer.from(url).toString('base64url')}.${kind === 'segment' ? 'ts' : 'm3u8'}`;
  const rewritten = await rewriteManifestAsync(
    '#EXTM3U\n#EXTINF:4,\nseg-1.jpg\n',
    'https://media.example.com/anime/hash/index.m3u8',
    encode,
    'segment',
  );
  assert.match(rewritten, /^\/stream\//m);
  assert.doesNotMatch(rewritten, /\[object Promise\]/);
});

test('blocks loopback, private and non-HTTPS media URLs', () => {
  assert.equal(isSafeMediaUrl(new URL('https://media.example.com/a.ts')), true);
  assert.equal(isSafeMediaUrl(new URL('http://media.example.com/a.ts')), false);
  assert.equal(isSafeMediaUrl(new URL('https://127.0.0.1/a.ts')), false);
  assert.equal(isSafeMediaUrl(new URL('https://192.168.1.2/a.ts')), false);
  assert.equal(isSafeMediaUrl(new URL('https://user:pass@media.example.com/a.ts')), false);
  assert.equal(isSafeMediaUrl(new URL('https://media.example.com:8443/a.ts')), false);
});
