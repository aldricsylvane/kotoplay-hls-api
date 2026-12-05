import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server.mjs';
import { errors } from '../lib/errors.mjs';

async function startApp(options = {}) {
  const server = http.createServer(createApp({
    relaySecret: 'server-test-secret',
    ...options,
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function postSources(base, body) {
  return fetch(`${base}/sources`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const EPISODE = 'https://kotoplay.to/watch/one-piece-odmau/1';
const FIXTURE = {
  episode_url: EPISODE,
  provider: 'kotoplay',
  title: 'One Piece',
  lang: 'sub',
  sources: [
    {
      name: 'HD-1',
      url: 'https://media.example.com/master.m3u8',
      type: 'master',
      variants: [
        {
          url: 'https://media.example.com/1080.m3u8',
          resolution: '1920x1080',
          bandwidth: 3_000_000,
          verified: true,
        },
      ],
      subtitles: [
        {
          url: 'https://media.example.com/eng.vtt',
          name: 'English',
          lang: 'en',
          default: true,
        },
      ],
      audio: [],
    },
  ],
};

test('serves the public player and static assets', async () => {
  const app = await startApp();
  try {
    const home = await fetch(`${app.base}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    const html = await home.text();
    assert.match(html, /KOTO PLAY/);
    assert.match(html, /src="\/app\.js"/);
    assert.match(html, /src="\/vendor\/hls\.min\.js"/);

    const script = await fetch(`${app.base}/app.js`);
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
    assert.match(await script.text(), /\/sources/);

    const styles = await fetch(`${app.base}/styles.css`);
    assert.equal(styles.status, 200);
    assert.match(styles.headers.get('content-type'), /text\/css/);

    const wrongMethod = await fetch(`${app.base}/`, { method: 'POST' });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'GET');
  } finally {
    await app.close();
  }
});

test('reports health, providers and CORS preflight', async () => {
  const app = await startApp();
  try {
    const health = await fetch(`${app.base}/health`);
    assert.equal(health.status, 200);
    const payload = await health.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.service, 'kotoplay-hls-api');

    const providers = await fetch(`${app.base}/providers`);
    assert.equal(providers.status, 200);
    assert.equal((await providers.json()).default, 'kotoplay');

    const preflight = await fetch(`${app.base}/sources`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
  } finally {
    await app.close();
  }
});

test('returns injected trending and series payloads', async () => {
  const app = await startApp({
    trending: async (page) => ({
      page,
      has_more: false,
      items: [{ routeId: 'one-piece-odmau', title: 'One Piece' }],
    }),
    series: async (routeId) => ({
      routeId,
      title: 'One Piece',
      episodes: [{ number: 1, sub: true, dub: true }],
    }),
  });
  try {
    const trending = await fetch(`${app.base}/trending?page=1`);
    assert.equal(trending.status, 200);
    assert.equal((await trending.json()).items[0].routeId, 'one-piece-odmau');

    const series = await fetch(`${app.base}/series/one-piece-odmau`);
    assert.equal(series.status, 200);
    assert.equal((await series.json()).episodes[0].number, 1);
  } finally {
    await app.close();
  }
});

test('search validates input and exposes the catalogue result', async () => {
  const app = await startApp({
    search: async (query) => ({
      query,
      items: [{ routeId: 'frieren-beyond-journey-s-end-c6fbj', title: 'Frieren' }],
    }),
  });
  try {
    const result = await fetch(`${app.base}/search?q=frieren`);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).items[0].title, 'Frieren');

    const short = await fetch(`${app.base}/search?q=a`);
    assert.equal(short.status, 400);
    assert.equal((await short.json()).error.code, 'INVALID_INPUT');

    const wrongMethod = await fetch(`${app.base}/search?q=frieren`, { method: 'POST' });
    assert.equal(wrongMethod.status, 405);
  } finally {
    await app.close();
  }
});

test('POST /sources adds signed relay URLs to every media layer', async () => {
  const app = await startApp({ resolve: async () => FIXTURE });
  try {
    const response = await postSources(app.base, { episode_url: EPISODE, lang: 'sub' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const payload = await response.json();
    const source = payload.sources[0];
    assert.match(source.relay_url, /^\/stream\/.+\.m3u8$/);
    assert.match(source.variants[0].relay_url, /^\/stream\/.+\.m3u8$/);
    assert.match(source.subtitles[0].relay_url, /^\/stream\/.+\.vtt$/);
    assert.equal(source.url, 'https://media.example.com/master.m3u8');

    const stream = await fetch(`${app.base}/stream/not-a-token`);
    assert.equal(stream.status, 410);
    assert.equal((await stream.json()).error.code, 'RELAY_LINK_EXPIRED');
  } finally {
    await app.close();
  }
});

test('POST /sources accepts metadata and rejects bad bodies and language', async () => {
  let seen;
  const app = await startApp({
    resolve: async (episodeUrl, options) => {
      seen = options;
      return FIXTURE;
    },
  });
  try {
    const ok = await postSources(app.base, {
      episode_url: EPISODE,
      lang: 'sub',
      server: 'default',
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(seen, { lang: 'sub', server: 'default' });

    const invalidJson = await postSources(app.base, '{"episode_url":');
    assert.equal(invalidJson.status, 400);
    assert.equal((await invalidJson.json()).error.code, 'INVALID_JSON');

    const missing = await postSources(app.base, {});
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.code, 'INVALID_INPUT');

    const badLang = await postSources(app.base, { episode_url: EPISODE, lang: 'both' });
    assert.equal(badLang.status, 400);

    const badServer = await postSources(app.base, { episode_url: EPISODE, server: 'beta' });
    assert.equal(badServer.status, 400);

    const wrongType = await fetch(`${app.base}/sources`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x',
    });
    assert.equal(wrongType.status, 415);
    assert.equal((await wrongType.json()).error.code, 'UNSUPPORTED_MEDIA_TYPE');
  } finally {
    await app.close();
  }
});

test('maps resolver errors to their public codes and statuses', async () => {
  const cases = [
    [errors.noHlsSource('none'), 404, 'NO_HLS_SOURCE'],
    [errors.languageUnavailable('no dub'), 409, 'LANGUAGE_UNAVAILABLE'],
    [errors.upstreamFailure('upstream'), 502, 'UPSTREAM_FAILURE'],
    [errors.timeout('slow'), 504, 'TIMEOUT'],
    [errors.episodeNotFound('missing'), 404, 'EPISODE_NOT_FOUND'],
  ];
  for (const [failure, status, code] of cases) {
    const app = await startApp({
      resolve: async () => {
        throw failure;
      },
    });
    try {
      const response = await postSources(app.base, { episode_url: EPISODE });
      assert.equal(response.status, status, code);
      assert.equal((await response.json()).error.code, code);
    } finally {
      await app.close();
    }
  }
});

test('rate limits repeated source lookups and rejects unknown paths', async () => {
  const app = await startApp({
    resolve: async () => FIXTURE,
    rateLimits: { sources: 1 },
  });
  try {
    const first = await postSources(app.base, { episode_url: EPISODE });
    assert.equal(first.status, 200);
    const second = await postSources(app.base, { episode_url: EPISODE });
    assert.equal(second.status, 429);
    assert.equal(second.headers.get('retry-after') !== null, true);
    assert.equal((await second.json()).error.code, 'RATE_LIMITED');

    const missing = await fetch(`${app.base}/download`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'NOT_FOUND');
  } finally {
    await app.close();
  }
});
