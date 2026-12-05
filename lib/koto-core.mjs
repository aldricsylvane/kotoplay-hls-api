import { parseManifest } from './manifest.mjs';

export const KOTO_ORIGIN = 'https://kotoplay.to';
export const KOTO_HOSTS = Object.freeze(['kotoplay.to', 'www.kotoplay.to']);
export const MEGA_ORIGIN = 'https://megaplay.buzz';
export const MEGA_HOSTS = Object.freeze(['megaplay.buzz', 'www.megaplay.buzz']);

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const JSON_TYPE = 'application/json';
const SOURCE_ENC_KEY = 'i?LMTAx0Q6,:}50U';
const SOURCE_ENC_IV = "W0;27ToaUpl_P%'c";
const MAX_VARIANTS = 12;
const MAX_VERIFY = 3;
const MAX_SEARCH = 24;

function allowedHost(value, hosts) {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.$/, '');
    return hosts.includes(host);
  } catch {
    return false;
  }
}

async function request(url, { json = false, timeoutMs = 15_000, maxBytes = 4 * 1024 * 1024, headers = {} } = {}) {
  let target;
  try {
    target = new URL(url);
  } catch {
    throw Object.assign(new Error('The upstream URL is invalid.'), { code: 'UPSTREAM_FAILURE' });
  }

  if (target.protocol !== 'https:' || target.username || target.password) {
    throw Object.assign(new Error('The upstream URL is not safe.'), { code: 'UPSTREAM_FAILURE' });
  }

  let response;
  try {
    response = await fetch(target, {
      headers: {
        'user-agent': USER_AGENT,
        'accept-language': 'en-US,en;q=0.9',
        referer: `${MEGA_ORIGIN}/`,
        ...headers,
      },
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw Object.assign(new Error(timedOut ? 'The upstream request timed out.' : 'The upstream request failed.'), {
      code: timedOut ? 'TIMEOUT' : 'UPSTREAM_FAILURE',
    });
  }

  if (!response.ok) {
    throw Object.assign(
      new Error(
        response.status === 404
          ? 'KotoPlay does not have that title, episode or stream.'
          : `The upstream service returned HTTP ${response.status}.`,
      ),
      { code: response.status === 404 ? 'EPISODE_NOT_FOUND' : 'UPSTREAM_FAILURE' },
    );
  }

  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) {
    throw Object.assign(new Error('The upstream response was larger than the allowed limit.'), {
      code: 'UPSTREAM_FAILURE',
    });
  }

  const body = await response.text();
  if (body.length > maxBytes) {
    throw Object.assign(new Error('The upstream response was larger than the allowed limit.'), {
      code: 'UPSTREAM_FAILURE',
    });
  }

  if (!json) return { body, url: response.url || target.href, status: response.status };

  try {
    return { data: JSON.parse(body), url: response.url || target.href };
  } catch {
    throw Object.assign(new Error('The upstream service returned invalid JSON.'), {
      code: 'UPSTREAM_FAILURE',
    });
  }
}

function kotoHeaders() {
  return {
    accept: JSON_TYPE,
    referer: `${KOTO_ORIGIN}/`,
    origin: KOTO_ORIGIN,
  };
}

function megaHeaders(embedUrl) {
  return {
    accept: 'application/json, text/javascript, */*; q=0.01',
    referer: embedUrl,
    origin: MEGA_ORIGIN,
    'x-requested-with': 'XMLHttpRequest',
  };
}

function absolute(value, base = KOTO_ORIGIN) {
  if (typeof value !== 'string' || !value) return null;
  try {
    return new URL(value, base).href;
  } catch {
    return null;
  }
}

function gqlString(value) {
  if (typeof value !== 'string') return null;
  return value
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function integer(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function score(value) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeTitle(item) {
  if (!item || typeof item.slug !== 'string' || typeof item.title !== 'string') return null;
  const genres = Array.isArray(item.genres)
    ? item.genres.map((genre) => (typeof genre === 'string' ? genre : genre?.name)).filter(Boolean).slice(0, 4)
    : [];
  return {
    routeId: item.slug,
    title: gqlString(item.title),
    native: gqlString(item.alternative) ?? null,
    year: integer(item.year),
    type: typeof item.type === 'string' ? item.type : null,
    status: typeof item.status === 'string' ? item.status : null,
    episodeCount: integer(item.ep_count) ?? integer(item.episodes),
    sub: integer(item.sub_count ?? item.is_sub) !== null && Number(item.sub_count ?? item.is_sub) > 0,
    dub: integer(item.dub_count ?? item.is_dub) !== null && Number(item.dub_count ?? item.is_dub) > 0,
    score: score(item.score ?? item.user_score),
    poster: absolute(item.poster, KOTO_ORIGIN),
    genres,
    synopsis: gqlString(item.short_description),
  };
}

function chapterEpisode(chapter) {
  const value = String(chapter?.chapter_number ?? '').trim();
  return /^\d{1,5}$/.test(value) ? Number(value) : null;
}

export async function searchTitles(query) {
  const trimmed = String(query ?? '').trim();
  if (trimmed.length < 2 || trimmed.length > 120) {
    throw Object.assign(new Error('Search needs 2–120 characters.'), { code: 'INVALID_INPUT' });
  }

  const { data } = await request(
    `${KOTO_ORIGIN}/data/browse?keyword=${encodeURIComponent(trimmed)}&page=1`,
    { json: true, headers: kotoHeaders(), maxBytes: 4 * 1024 * 1024 },
  );

  const items = Array.isArray(data?.anime) ? data.anime : [];
  const normalized = items.map(normalizeTitle).filter(Boolean).slice(0, MAX_SEARCH);

  return {
    query: trimmed,
    items: normalized,
    studios: [],
    genres: [],
    did_you_mean: null,
    has_more: data?.has_more === true,
    page: Number.isInteger(data?.page) ? data.page : 1,
  };
}

export async function getTrending(page = 1) {
  const safePage = Number.isInteger(page) && page > 0 && page <= 20 ? page : 1;
  const { data } = await request(
    `${KOTO_ORIGIN}/data/browse?view=trending&page=${safePage}`,
    { json: true, headers: kotoHeaders(), maxBytes: 4 * 1024 * 1024 },
  );
  const items = Array.isArray(data?.anime) ? data.anime : [];
  return {
    page: safePage,
    has_more: data?.has_more === true,
    items: items.map(normalizeTitle).filter(Boolean).slice(0, MAX_SEARCH),
  };
}

export async function getSeries(routeId) {
  const slug = String(routeId ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,199}$/.test(slug)) {
    throw Object.assign(new Error('The route id is not a KotoPlay slug.'), { code: 'INVALID_INPUT' });
  }

  const { data } = await request(`${KOTO_ORIGIN}/data/anime?slug=${encodeURIComponent(slug)}`, {
    json: true,
    headers: kotoHeaders(),
  });

  const titles = Array.isArray(data?.anime) ? data.anime : [];
  const main = titles.find((item) => item?.slug === slug) ?? titles[0];
  if (!main) {
    throw Object.assign(new Error('KotoPlay does not have that title.'), { code: 'EPISODE_NOT_FOUND' });
  }

  const chapters = Array.isArray(main.chapters) ? main.chapters : [];
  const episodes = chapters
    .map((chapter) => {
      const number = chapterEpisode(chapter);
      if (!number) return null;
      return {
        number,
        title: gqlString(chapter.title) ?? null,
        jpTitle: gqlString(chapter.jp_title) ?? null,
        id: integer(chapter.id),
        sId: typeof chapter.s_id === 'string' || Number.isInteger(chapter.s_id)
          ? String(chapter.s_id)
          : null,
        sub: Number(chapter.is_sub) > 0,
        dub: Number(chapter.is_dub) > 0,
        filler: Number(chapter.is_filler) === 1,
        views: integer(chapter.views),
        url: `${KOTO_ORIGIN}/watch/${main.slug}/${number}`,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.number - b.number);

  const normalized = normalizeTitle(main) ?? {};
  return {
    ...normalized,
    routeId: main.slug,
    title: gqlString(main.title) ?? main.slug,
    native: gqlString(main.alternative) ?? null,
    year: integer(main.year),
    type: typeof main.type === 'string' ? main.type : null,
    status: typeof main.status === 'string' ? main.status : null,
    episodeCount: Number.isInteger(Number(main.ep_count))
      ? Number(main.ep_count)
      : episodes.length,
    sub: episodes.some((episode) => episode.sub),
    dub: episodes.some((episode) => episode.dub),
    score: score(main.score ?? main.user_score),
    poster: absolute(main.poster, KOTO_ORIGIN),
    background: absolute(main.background_image ?? main.spotlight_bg, KOTO_ORIGIN),
    genres: Array.isArray(main.genres)
      ? main.genres.map((genre) => genre?.name).filter(Boolean).slice(0, 6)
      : [],
    synopsis: gqlString(main.description ?? main.short_description),
    source: 'kotoplay.to',
    seasons: Array.isArray(data.seasons) ? data.seasons.length : 1,
    episodes,
  };
}

export async function getServers(chapterId) {
  const id = String(chapterId ?? '');
  if (!/^\d{1,9}$/.test(id)) {
    throw Object.assign(new Error('The KotoPlay chapter id is invalid.'), { code: 'INVALID_INPUT' });
  }
  const { data } = await request(`${KOTO_ORIGIN}/data/servers?chapter=${id}`, {
    json: true,
    headers: kotoHeaders(),
    maxBytes: 512 * 1024,
  });
  if (!data?.ok || !data?.servers || typeof data.s_id !== 'string') {
    throw Object.assign(new Error('KotoPlay did not return a server selection.'), {
      code: 'NO_HLS_SOURCE',
    });
  }
  return {
    chapterId: Number(data.chapter_id),
    sId: data.s_id,
    servers: data.servers,
  };
}

function padKey(value, length) {
  const bytes = new Uint8Array(length);
  bytes.set(new TextEncoder().encode(String(value)).subarray(0, length));
  return bytes;
}

function base64UrlDecode(value) {
  let text = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const remainder = text.length % 4;
  if (remainder) text += '='.repeat(4 - remainder);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function decryptSourcePayload(encoded) {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > 16_384) {
    throw Object.assign(new Error('MegaPlay returned an invalid encrypted source.'), {
      code: 'UPSTREAM_FAILURE',
    });
  }

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      padKey(SOURCE_ENC_KEY, 32),
      { name: 'AES-CBC' },
      false,
      ['decrypt'],
    );
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: padKey(SOURCE_ENC_IV, 16) },
      key,
      base64UrlDecode(encoded),
    );
    const payload = JSON.parse(new TextDecoder().decode(plain));
    if (!payload || typeof payload.file !== 'string' || !payload.file) {
      throw new Error('missing file');
    }
    return payload;
  } catch {
    throw Object.assign(new Error('MegaPlay’s encrypted source could not be opened.'), {
      code: 'UPSTREAM_FAILURE',
    });
  }
}

async function playerDataId(embedUrl) {
  try {
    const { body } = await request(embedUrl, {
      timeoutMs: 15_000,
      maxBytes: 512 * 1024,
      headers: { accept: 'text/html,application/xhtml+xml', referer: `${KOTO_ORIGIN}/` },
    });
    return /data-id="(\d{1,12})"/.exec(body)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function resolveMegaServer(selected, lang) {
  const embedUrl = absolute(selected.link, MEGA_ORIGIN);
  if (!embedUrl || !allowedHost(embedUrl, MEGA_HOSTS)) return null;

  const sid = /\/stream\/s-2\/([^/?#]+)/.exec(new URL(embedUrl).pathname)?.[1] ?? null;
  const playerId = await playerDataId(embedUrl);
  const ids = [...new Set([playerId, sid].filter(Boolean))];
  if (ids.length === 0) return null;

  for (const id of ids) {
    let data;
    try {
      ({ data } = await request(
        `${MEGA_ORIGIN}/stream/getSources?id=${encodeURIComponent(id)}&platform=OTHER&st=other&_=${Date.now()}`,
        {
          json: true,
          headers: megaHeaders(embedUrl),
          maxBytes: 512 * 1024,
          timeoutMs: 20_000,
        },
      ));
    } catch {
      continue;
    }

    let payload = data;
    if (!payload?.file && payload?.enc) {
      try {
        payload = { ...data, ...(await decryptSourcePayload(payload.enc)) };
      } catch {
        payload = null;
      }
    }
    if (!payload?.file) continue;

    return {
      server: String(selected.name ?? 'MegaPlay'),
      embedUrl,
      sid,
      file: absolute(payload.file, MEGA_ORIGIN),
      tracks: Array.isArray(payload.tracks) ? payload.tracks : [],
      lang,
      intro: data.intro ?? payload.intro ?? null,
      outro: data.outro ?? payload.outro ?? null,
    };
  }
  return null;
}

async function megaSource(servers, lang) {
  const candidates = (Array.isArray(servers?.[lang]) ? servers[lang] : []).filter(
    (item) => typeof item?.link === 'string' && item.link.length > 0,
  );
  if (candidates.length === 0) {
    throw Object.assign(
      new Error(
        lang === 'dub'
          ? 'KotoPlay does not expose an English dub for this episode.'
          : 'KotoPlay does not expose a subtitled stream for this episode.',
      ),
      { code: 'LANGUAGE_UNAVAILABLE' },
    );
  }

  const ordered = [
    ...candidates.filter((item) => /^HD-1$/i.test(String(item?.name ?? ''))),
    ...candidates.filter((item) => !/^HD-1$/i.test(String(item?.name ?? ''))),
  ];

  for (const selected of ordered) {
    const resolved = await resolveMegaServer(selected, lang);
    if (resolved) return resolved;
  }

  throw Object.assign(new Error('MegaPlay did not expose an HLS source for this episode.'), {
    code: 'NO_HLS_SOURCE',
  });
}

async function verifyVariant(variant) {
  try {
    const { body } = await request(variant.url, { timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024 });
    return /^#EXTM3U/.test(body.replace(/^\uFEFF/, '').trimStart());
  } catch (error) {
    if (globalThis.process?.env?.KOTO_DEBUG === '1') {
      console.error('variant verification failed', variant.url, error?.code, error?.message);
    }
    return false;
  }
}

export async function resolveEpisode(episodeUrl, { lang = 'sub', server = 'default' } = {}) {
  let parsed;
  try {
    parsed = new URL(episodeUrl);
  } catch {
    throw Object.assign(new Error('The KotoPlay episode URL is invalid.'), { code: 'INVALID_INPUT' });
  }

  if (!allowedHost(parsed.href, KOTO_HOSTS) || parsed.protocol !== 'https:') {
    throw Object.assign(new Error('The URL is not a KotoPlay watch page.'), { code: 'INVALID_INPUT' });
  }
  if (server !== 'default') {
    throw Object.assign(new Error('KotoPlay uses one direct MegaPlay HLS source; use server=default.'), {
      code: 'SERVER_UNAVAILABLE',
    });
  }

  const watch = /^\/watch\/([^/]+)\/(?:ep-)?(\d{1,5})\/?$/.exec(parsed.pathname);
  if (!watch) {
    throw Object.assign(
      new Error('The episode URL must look like https://kotoplay.to/watch/one-piece-odmau/1.'),
      { code: 'INVALID_INPUT' },
    );
  }

  const routeId = decodeURIComponent(watch[1]);
  const episodeNumber = Number(watch[2]);
  const series = await getSeries(routeId);
  const episode = series.episodes.find((item) => item.number === episodeNumber);
  if (!episode) {
    throw Object.assign(new Error('That episode is not listed for this KotoPlay title.'), {
      code: 'EPISODE_NOT_FOUND',
    });
  }

  const available = lang === 'dub' ? episode.dub : episode.sub;
  if (!available) {
    throw Object.assign(
      new Error(
        lang === 'dub'
          ? 'This episode has no English dub on KotoPlay.'
          : 'This episode has no subtitled stream on KotoPlay.',
      ),
      { code: 'LANGUAGE_UNAVAILABLE' },
    );
  }
  if (!episode.id) {
    throw Object.assign(new Error('KotoPlay did not expose this episode id.'), {
      code: 'NO_HLS_SOURCE',
    });
  }

  const selection = await getServers(episode.id);
  const mega = await megaSource(selection.servers, lang);
  if (!mega.file) {
    throw Object.assign(new Error('MegaPlay did not expose a playable HLS manifest.'), {
      code: 'NO_HLS_SOURCE',
    });
  }

  const { body: master, url: masterUrl } = await request(mega.file, {
    timeoutMs: 20_000,
    maxBytes: 4 * 1024 * 1024,
    headers: { referer: MEGA_ORIGIN + '/' },
  });
  if (!/^#EXTM3U/.test(master.replace(/^\uFEFF/, '').trimStart())) {
    throw Object.assign(new Error('The MegaPlay source was not an HLS manifest.'), {
      code: 'NO_HLS_SOURCE',
    });
  }

  const parsedManifest = parseManifest(master, masterUrl);
  const verified = [];
  for (const variant of parsedManifest.variants.slice(0, MAX_VARIANTS)) {
    const ok = await verifyVariant(variant);
    verified.push({ ...variant, verified: ok });
    if (ok && verified.filter((item) => item.verified).length >= MAX_VERIFY) break;
  }

  const subtitles = mega.tracks
    .filter((track) => {
      if (!track || typeof track.file !== 'string') return false;
      const kind = String(track.kind ?? '').toLowerCase();
      return kind === 'captions' || kind === 'subtitles' || kind === '' || /\.vtt(?:$|\?)/i.test(track.file);
    })
    .filter((track) => !/thumbnail/i.test(String(track.kind ?? track.file)))
    .slice(0, 24)
    .map((track, index) => ({
      url: absolute(track.file, MEGA_ORIGIN),
      name: gqlString(track.label) ?? `Track ${index + 1}`,
      lang: String(track.label ?? '').toLowerCase().startsWith('english') ? 'en' : '',
      default: track.default === true || index === 0,
      forced: false,
    }))
    .filter((track) => track.url);

  return {
    episode_url: `https://kotoplay.to/watch/${routeId}/${episodeNumber}`,
    provider: 'kotoplay',
    title: series.title,
    route_id: routeId,
    season: 1,
    episode: episodeNumber,
    lang,
    server: 'default',
    episode_meta: {
      title: episode.title,
      jp_title: episode.jpTitle,
      filler: episode.filler,
      s_id: mega.sid,
      chapter_id: episode.id,
    },
    intro: mega.intro,
    outro: mega.outro,
    sources: [
      {
        id: `megaplay-${routeId}-${episodeNumber}-${lang}`,
        name: mega.server,
        kind: 'hls',
        playable: true,
        quality:
          verified.filter((variant) => variant.verified).length > 0
            ? `${verified.filter((variant) => variant.verified).length} verified variants`
            : 'master playlist',
        note: 'MegaPlay direct HLS. Segment filenames use misleading image extensions; the relay normalizes media types and proxies them with CORS.',
        url: mega.file,
        type: parsedManifest.type,
        language: lang,
        server: 'default',
        hard: false,
        variants:
          verified.length > 0
            ? verified
            : parsedManifest.variants.map((variant) => ({ ...variant, verified: false })),
        subtitles,
        audio: parsedManifest.audio,
      },
    ],
    note:
      'MegaPlay manifests are short-lived and tied to the resolved episode. Segment names look like .jpg/.html files but contain real MPEG-TS; use the relay URLs and do not hotlink the upstream CDN.',
  };
}
