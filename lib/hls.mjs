import net from 'node:net';
import { isPrivateAddress } from './ip.mjs';
import { errors } from './errors.mjs';

const STREAM_INF = '#EXT-X-STREAM-INF:';
const MEDIA_INF = '#EXT-X-MEDIA:';
const RESOLUTION_PATTERN = /^\d{2,5}x\d{2,5}$/;
const BANDWIDTH_PATTERN = /^\d+$/;

function parseAttributes(source) {
  const attributes = Object.create(null);
  let index = 0;

  while (index < source.length) {
    const equals = source.indexOf('=', index);
    if (equals === -1) break;

    const key = source.slice(index, equals).trim();
    index = equals + 1;

    let value = '';
    if (source[index] === '"') {
      index += 1;
      while (index < source.length && source[index] !== '"') {
        value += source[index];
        index += 1;
      }
      index += 1;
    } else {
      let end = source.indexOf(',', index);
      if (end === -1) end = source.length;
      value = source.slice(index, end).trim();
      index = end;
    }

    if (key) attributes[key.toUpperCase()] = value;
    while (source[index] === ',' || source[index] === ' ') index += 1;
  }

  return attributes;
}

function isSafePlaybackUrl(url) {
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
  if (host.endsWith('.internal') || host.endsWith('.home.arpa')) return false;
  if (net.isIP(host) && isPrivateAddress(host)) return false;

  return true;
}

export function parseManifest(text, baseUrl) {
  const source = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const lines = source.split('\n').map((line) => line.trim());

  const first = lines.find((line) => line.length > 0);
  if (!first || !first.startsWith('#EXTM3U')) {
    throw errors.noHlsSource('The playback source did not return an HLS manifest.');
  }

  const variants = [];
  const subtitles = [];
  const audio = [];
  const seen = new Set();
  const seenSubtitles = new Set();
  const seenAudio = new Set();

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith(MEDIA_INF)) {
      const attributes = parseAttributes(line.slice(MEDIA_INF.length));
      const type = String(attributes.TYPE ?? '').toUpperCase();
      if (type !== 'SUBTITLES' && type !== 'AUDIO') continue;
      if (typeof attributes.URI !== 'string' || !attributes.URI) continue;
      let url;
      try {
        url = new URL(attributes.URI, baseUrl);
      } catch {
        continue;
      }
      if (!isSafePlaybackUrl(url)) continue;
      const seenForType = type === 'SUBTITLES' ? seenSubtitles : seenAudio;
      if (seenForType.has(url.href)) continue;
      seenForType.add(url.href);
      const track = {
        url: url.href,
        name: attributes.NAME || attributes.LANGUAGE || `Track ${subtitles.length + 1}`,
        lang: attributes.LANGUAGE || '',
        default: attributes.DEFAULT === 'YES',
        forced: attributes.FORCED === 'YES',
      };
      if (type === 'SUBTITLES') subtitles.push(track);
      else audio.push(track);
      continue;
    }
    if (!line.startsWith(STREAM_INF)) continue;

    const attributes = parseAttributes(line.slice(STREAM_INF.length));

    let uri = null;
    for (let next = index + 1; next < lines.length; next += 1) {
      if (lines[next].length === 0 || lines[next].startsWith('#')) continue;
      uri = lines[next];
      break;
    }
    if (!uri) continue;

    let url;
    try {
      url = new URL(uri, baseUrl);
    } catch {
      continue;
    }
    if (!isSafePlaybackUrl(url) || seen.has(url.href)) continue;
    seen.add(url.href);

    const variant = { url: url.href };
    const resolution = attributes.RESOLUTION;
    if (resolution && RESOLUTION_PATTERN.test(resolution)) variant.resolution = resolution;
    const bandwidth = attributes.BANDWIDTH;
    if (bandwidth && BANDWIDTH_PATTERN.test(bandwidth)) variant.bandwidth = Number(bandwidth);

    variants.push(variant);
  }

  if (variants.length > 0) {
    return { type: 'master', variants, subtitles, audio };
  }

  const isMediaPlaylist = lines.some(
    (line) =>
      line.startsWith('#EXTINF:') ||
      line.startsWith('#EXT-X-TARGETDURATION:') ||
      line.startsWith('#EXT-X-MEDIA-SEQUENCE:'),
  );
  if (isMediaPlaylist) {
    return { type: 'media', variants: [], subtitles: [], audio: [] };
  }

  throw errors.noHlsSource('The playback source is not a usable HLS playlist.');
}
