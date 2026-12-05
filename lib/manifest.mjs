const STREAM_INF = '#EXT-X-STREAM-INF:';
const MEDIA_INF = '#EXT-X-MEDIA:';
const RESOLUTION = /^\d{2,5}x\d{2,5}$/;
const BANDWIDTH = /^\d+$/;

export function parseAttributes(source) {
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

function isPrivateIpv4(host) {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

export function isSafeMediaUrl(input) {
  let url = input;
  if (!(url instanceof URL)) {
    try {
      url = new URL(String(input));
    } catch {
      return false;
    }
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
  if (host.endsWith('.internal') || host.endsWith('.home.arpa')) return false;
  if (host.includes(':') && (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80'))) {
    return false;
  }
  if (isPrivateIpv4(host)) return false;
  return true;
}

export function parseManifest(text, baseUrl) {
  const source = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const lines = source.split('\n').map((line) => line.trim());
  const first = lines.find((line) => line.length > 0);
  if (!first || !first.startsWith('#EXTM3U')) {
    throw new Error('The media host did not return an HLS manifest.');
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
      if (!isSafeMediaUrl(url)) continue;

      const seenType = type === 'SUBTITLES' ? seenSubtitles : seenAudio;
      if (seenType.has(url.href)) continue;
      seenType.add(url.href);

      const track = {
        url: url.href,
        name:
          attributes.NAME ||
          attributes.LANGUAGE ||
          (type === 'SUBTITLES' ? `Track ${subtitles.length + 1}` : `Audio ${audio.length + 1}`),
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
    if (!isSafeMediaUrl(url) || seen.has(url.href)) continue;
    seen.add(url.href);

    const variant = { url: url.href };
    if (attributes.RESOLUTION && RESOLUTION.test(attributes.RESOLUTION)) {
      variant.resolution = attributes.RESOLUTION;
    }
    if (attributes.BANDWIDTH && BANDWIDTH.test(attributes.BANDWIDTH)) {
      variant.bandwidth = Number(attributes.BANDWIDTH);
    }
    if (attributes.CODECS) variant.codecs = attributes.CODECS;
    variants.push(variant);
  }

  if (variants.length > 0) {
    return { type: 'master', variants, subtitles, audio };
  }

  const isMedia = lines.some(
    (line) =>
      line.startsWith('#EXTINF:') ||
      line.startsWith('#EXT-X-TARGETDURATION:') ||
      line.startsWith('#EXT-X-MEDIA-SEQUENCE:'),
  );
  if (isMedia) return { type: 'media', variants: [], subtitles: [], audio: [] };

  throw new Error('The playback source is not a usable HLS playlist.');
}

export async function rewriteManifestAsync(text, baseUrl, encode, segmentKind = 'segment') {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const output = [];
  let playlistNext = false;
  const URI = /URI="([^"]+)"/g;

  for (const line of lines) {
    if (line.length === 0) {
      output.push(line);
      continue;
    }

    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        playlistNext = true;
        output.push(line);
        continue;
      }
      let kind = 'manifest';
      if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) kind = 'segment';
      else if (/^#EXT-X-MEDIA:.*TYPE=SUBTITLES/i.test(line)) kind = 'subtitle-manifest';
      else if (/^#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(line)) kind = 'audio-manifest';

      const matches = [...line.matchAll(URI)];
      let replaced = line;
      for (const match of matches) {
        try {
          const target = new URL(match[1], baseUrl);
          if (!isSafeMediaUrl(target)) continue;
          replaced = replaced.replace(match[0], `URI="${await encode(target.href, kind)}"`);
        } catch {
          // keep the original attribute
        }
      }
      output.push(replaced);
      continue;
    }

    const kind = playlistNext ? 'manifest' : segmentKind;
    playlistNext = false;
    try {
      const target = new URL(line, baseUrl);
      if (!isSafeMediaUrl(target)) {
        output.push(line);
        continue;
      }
      output.push(await encode(target.href, kind));
    } catch {
      output.push(line);
    }
  }

  return output.join('\n');
}

export function rewriteManifest(text, baseUrl, encode, segmentKind = 'segment') {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let playlistNext = false;
  const URI = /URI="([^"]+)"/g;

  return lines
    .map((line) => {
      if (line.length === 0) return line;

      if (line.startsWith('#')) {
        if (line.startsWith('#EXT-X-STREAM-INF')) {
          playlistNext = true;
          return line;
        }
        let kind = 'manifest';
        if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) {
          kind = 'segment';
        } else if (/^#EXT-X-MEDIA:.*TYPE=SUBTITLES/i.test(line)) {
          kind = 'subtitle-manifest';
        } else if (/^#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(line)) {
          kind = 'audio-manifest';
        }
        return line.replace(URI, (match, uri) => {
          try {
            const target = new URL(uri, baseUrl);
            if (!isSafeMediaUrl(target)) return match;
            return `URI="${encode(target.href, kind)}"`;
          } catch {
            return match;
          }
        });
      }

      const kind = playlistNext ? 'manifest' : segmentKind;
      playlistNext = false;
      try {
        const target = new URL(line, baseUrl);
        if (!isSafeMediaUrl(target)) return line;
        return encode(target.href, kind);
      } catch {
        return line;
      }
    })
    .join('\n');
}
