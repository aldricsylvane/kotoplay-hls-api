# KotoPlay HLS API

Public, zero-dependency reader for the [KotoPlay](https://kotoplay.to/) anime
catalogue plus a verified HLS resolver: search, trending, series, episodes and a
signed media relay that plays the real MegaPlay streams in the browser.

- **Live preview:** published Sites preview environment
- **Live production:** published Sites production environment

The live deployment URLs are shown in the Sites project panel. The code itself
is plain Node + a Cloudflare Worker module with no platform SDK or generated
boilerplate.

## How it works

1. `GET /data/browse` and `GET /data/anime` on KotoPlay provide the catalogue.
2. `GET /data/servers?chapter=<chapter id>` returns MegaPlay `s_id`s for SUB/DUB.
3. `GET megaplay.buzz/stream/getSources?id=<s_id>` returns AES-encrypted sources.
4. The payload is decrypted (AES-256-CBC), exposing the master playlist and WebVTT
   subtitles.
5. Variants are verified (real HTTP 200 + MPEG-TS bytes), then the API hands out
   **signed relay URLs** for master, variants, segments and subtitles, so the
   upstream CDN is never exposed and Range requests keep seeking fast.

## Routes

| Method | Path | Description |
| --- | --- | --- |
| GET | `/` | Branded web player UI (Koto orange/cyan) |
| GET | `/health` | Liveness + runtime (`node` or `worker`) |
| GET | `/providers` | Provider list |
| GET | `/metrics` | Minimal counters |
| GET | `/trending?page=1` | Trending catalogue |
| GET | `/search?q=<term>` | Catalogue search |
| GET | `/series/<routeId>` | Series, chapters and seasons |
| POST | `/sources` | Resolve an episode to signed sources |
| GET | `/stream/<token>` | Signed master/variant/segment/subtitle relay |

`POST /sources` body:

```json
{ "episode_url": "https://kotoplay.to/watch/one-piece-odmau/1", "lang": "sub" }
```

Use `lang: "dub"` for English dubs. Each source carries `relay_url`,
`variants[].relay_url`, `subtitles[].relay_url` and `audio[].relay_url`.

## Run locally

```sh
node server.mjs                 # Node API + UI on http://127.0.0.1:8787
bun run worker:build            # bundle the Cloudflare Worker to dist/worker.js
bun run worker:dev              # workerd on http://127.0.0.1:8791
```

## Verify

```sh
node --test                          # 15 offline tests
node scripts/live-check.mjs          # live KotoPlay → MegaPlay → HLS chain
node scripts/live-relay-check.mjs     # live signed Node relay chain
node scripts/worker-check.mjs         # running worker/Site end-to-end check
BASE_URL=<public site URL> node scripts/worker-check.mjs
```

`scripts/worker-check.mjs` checks health, static UI, trending, search, series,
`POST /sources`, then fetches a signed master → variant → 188-byte MPEG-TS range
segment → WebVTT subtitle and asserts same-origin relay URLs, HTTP 206,
`video/mp2t`, TS sync byte `0x47` and CORS. It also checks error handling
(400/405/404/410).

## Deployment

The Worker deploys to Cloudflare-compatible Sites hosting with `sites.manifest.json`:

```sh
bun run worker:build
# sites_deploy with sites.manifest.json (entrypoint dist/worker.js, assets ./public)
```

## Notes

- Only soft-subtitle HLS is exposed; KotoPlay/MegaPlay offer no hardsub track.
- Media fetches send `Referer: https://megaplay.buzz/`; the relay checks every
  upstream and redirected host against a private-IP/loopback blocklist.
- Site tokens are HMAC-signed with a 1-hour TTL and are not credentials.
- This reader serves public catalogue metadata only.
