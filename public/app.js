import { createPlayer } from '/player.js';

const view = document.querySelector('#view');
const form = document.querySelector('#search-form');
const input = document.querySelector('#q');
const SUGGESTIONS = ['Frieren', 'One Piece', 'Solo Leveling', 'Blue Lock'];
const EPISODE_PAGE_SIZE = 100;

let player = null;
let watchToken = 0;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(className, text, href) {
  const node = el('a', className, text);
  node.href = href;
  return node;
}

function setView(...nodes) {
  view.replaceChildren(...nodes);
  view.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function destroyPlayer() {
  if (player) {
    player.destroy();
    player = null;
  }
}

function formatScore(score) {
  return typeof score === 'number' && Number.isFinite(score) ? score.toFixed(2) : null;
}

function formatCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(number);
}

function errorObject(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function api(path, options) {
  const response = await fetch(path, options);
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.error) {
    throw errorObject(
      payload?.error?.code ?? `HTTP_${response.status}`,
      payload?.error?.message ?? 'The API returned an unreadable response.',
    );
  }
  return payload;
}

function parseHash() {
  const raw = location.hash.replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(query);

  if (parts.length === 0) return { name: 'home' };
  if (parts[0] === 'search') return { name: 'search', query: params.get('q') ?? '' };
  if (parts[0] === 'series' && parts[1]) {
    return {
      name: 'series',
      routeId: decodeURIComponent(parts[1]),
      page: Number.parseInt(params.get('page') ?? '', 10) || null,
    };
  }
  if (parts[0] === 'watch' && parts[1] && parts[2]) {
    return {
      name: 'watch',
      routeId: decodeURIComponent(parts[1]),
      episode: Number.parseInt(parts[2], 10),
      lang: parts[3] === 'dub' || params.get('lang') === 'dub' ? 'dub' : 'sub',
      url: params.get('url'),
    };
  }
  return { name: 'home' };
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function posterElement(item, className = 'poster') {
  const frame = el('div', className);
  if (item.poster) {
    const image = el('img');
    image.src = item.poster;
    image.alt = `${item.title} poster`;
    image.loading = 'lazy';
    image.decoding = 'async';
    frame.append(image);
  } else {
    frame.append(el('span', 'poster-fallback', item.title.slice(0, 1)));
  }
  return frame;
}

function flagRow(item, showEpisodes = true) {
  const flags = el('p', 'flags');
  if (item.sub) flags.append(el('span', 'flag sub', 'SUB'));
  if (item.dub) flags.append(el('span', 'flag dub', 'DUB'));
  if (showEpisodes && Number(item.episodeCount) > 0) {
    flags.append(el('span', 'flag episodes', `${item.episodeCount} ep`));
  }
  return flags;
}

function posterCard(item) {
  const card = link('card', '', `#/series/${encodeURIComponent(item.routeId)}`);
  card.append(posterElement(item));

  const body = el('div', 'card-body');
  body.append(el('h3', 'card-title', item.title));
  const meta = [item.type, item.year].filter(Boolean);
  const score = formatScore(item.score);
  if (score) meta.push(`★ ${score}`);
  body.append(el('p', 'card-meta', meta.join(' · ')));
  body.append(flagRow(item));
  card.append(body);
  return card;
}

function loadingState(label, detail = '') {
  const panel = el('section', 'panel loading');
  panel.append(el('div', 'spinner'), el('p', '', label));
  if (detail) panel.append(el('p', 'hint', detail));
  return panel;
}

function errorState(error, retry) {
  const panel = el('section', 'panel error');
  panel.append(el('p', 'error-code', error.code ?? 'ERROR'));
  panel.append(el('p', 'error-message', error.message));
  const actions = el('div', 'error-actions');
  if (retry) {
    const button = el('button', 'primary', 'Try again');
    button.type = 'button';
    button.addEventListener('click', retry);
    actions.append(button);
  }
  const home = link('button ghost', 'Back to trending', '#/');
  actions.append(home);
  panel.append(actions);
  return panel;
}

function searchBox() {
  const wrap = el('form', 'hero-search');
  wrap.setAttribute('role', 'search');
  const field = el('input');
  field.type = 'search';
  field.placeholder = 'Search the KotoPlay catalogue…';
  field.required = true;
  field.setAttribute('aria-label', 'Search KotoPlay');
  field.value = '';
  const button = el('button', '', 'Find anime');
  button.type = 'submit';
  wrap.append(field, button);
  wrap.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = field.value.trim();
    if (title) go(`#/search?q=${encodeURIComponent(title)}`);
  });
  return wrap;
}

async function homeView() {
  destroyPlayer();
  const page = el('div', 'home');
  page.append(loadingState('Reading KotoPlay trending…'));

  const panel = el('section', 'home-loading');
  setView(page);

  try {
    const trending = await api('/trending?page=1');
    const items = trending.items ?? [];
    const hero = items[0];

    const stage = el('section', 'hero-stage');
    if (hero?.background || hero?.poster) {
      const art = el('img', 'hero-art');
      art.src = hero.background || hero.poster;
      art.alt = '';
      art.decoding = 'async';
      stage.append(art);
    }
    stage.append(el('div', 'hero-shade'));

    const copy = el('div', 'hero-copy');
    copy.append(el('p', 'eyebrow', 'KOTOPLAY · PUBLIC CATALOGUE'));
    const heading = el('h1', 'display');
    heading.append(el('span', 'gradient', 'Find it. Play it.'));
    heading.append(el('br'));
    heading.append(document.createTextNode('Frame by frame.'));
    copy.append(heading);
    copy.append(
      el(
        'p',
        'lede',
        'Search the KotoPlay catalogue, choose SUB or DUB, and watch the direct MegaPlay HLS stream — verified from master playlist to the playable segment.',
      ),
    );
    copy.append(searchBox());

    const chips = el('div', 'chips');
    for (const suggestion of SUGGESTIONS) {
      const chip = el('button', 'chip', suggestion);
      chip.type = 'button';
      chip.addEventListener('click', () => go(`#/search?q=${encodeURIComponent(suggestion)}`));
      chips.append(chip);
    }
    copy.append(el('p', 'chip-label', 'Jump in'), chips);
    stage.append(copy);

    if (hero) {
      const heroLink = link('hero-card', '', `#/series/${encodeURIComponent(hero.routeId)}`);
      heroLink.append(posterElement(hero, 'hero-poster'));
      const cardBody = el('div', 'hero-card-body');
      cardBody.append(el('span', 'hero-kicker', 'TRENDING NOW'));
      cardBody.append(el('h2', '', hero.title));
      const stats = el('div', 'hero-stats');
      const score = formatScore(hero.score);
      if (score) stats.append(el('span', '', `★ ${score}`));
      if (hero.episodeCount) stats.append(el('span', '', `${hero.episodeCount} episodes`));
      stats.append(el('span', 'verified', 'HLS READY'));
      cardBody.append(stats);
      heroLink.append(cardBody);
      stage.append(heroLink);
    }

    page.replaceChildren(stage);

    const strip = el('section', 'feature-strip');
    const features = [
      ['01', 'Catalogue', 'Live KotoPlay search and episode metadata, not a hardcoded demo list.'],
      ['02', 'Resolve', 'MegaPlay encrypted sources are opened server-side and turned into a master playlist.'],
      ['03', 'Relay', 'Signed manifests, subtitles and MPEG-TS segments with CORS, byte ranges and no hotlinking.'],
      ['04', 'Play', 'hls.js with adaptive quality, soft subtitles, audio tracks, keyboard controls and PiP.'],
    ];
    for (const [number, title, description] of features) {
      const feature = el('article', 'feature');
      feature.append(el('span', 'feature-number', number));
      feature.append(el('h3', '', title));
      feature.append(el('p', '', description));
      strip.append(feature);
    }
    page.append(strip);

    const head = el('div', 'panel-head');
    const headingWrap = el('div');
    headingWrap.append(el('p', 'eyebrow', 'LIVE FROM THE PUBLIC INDEX'));
    headingWrap.append(el('h2', 'section-title', 'Trending on KotoPlay'));
    head.append(headingWrap);
    head.append(link('button ghost', 'Open full browse', '#/search?q=one'));
    page.append(head);

    const grid = el('div', 'grid');
    for (const item of items.slice(0, 18)) grid.append(posterCard(item));
    page.append(grid);

    const proof = el('section', 'proof');
    const proofText = el('div');
    proofText.append(el('p', 'eyebrow', 'READ THE CHAIN'));
    proofText.append(el('h2', 'section-title', 'Public catalogue in. Verified HLS out.'));
    proofText.append(
      el(
        'p',
        'lede',
        'No browser scraping, no third-party iframe and no opaque player. The API walks KotoPlay’s own JSON routes, selects the episode’s server id, opens MegaPlay’s encrypted payload, then checks the master and variant playlists before returning a source.',
      ),
    );
    proof.append(proofText);
    const chain = el('ol', 'chain');
    for (const step of [
      '/data/anime → chapters',
      '/data/servers → MegaPlay s_id',
      'getSources → AES-CBC → master.m3u8',
      'relay → /stream → playable TS',
    ]) {
      chain.append(el('li', '', step));
    }
    proof.append(chain);
    page.append(proof);
  } catch (error) {
    setView(errorState(error, () => render()));
    return;
  }

  setView(page);
}

async function searchView(query) {
  destroyPlayer();
  const trimmed = query.trim();
  if (!trimmed) {
    go('#/');
    return;
  }
  input.value = trimmed;

  const page = el('div', 'search-page');
  page.append(loadingState(`Searching KotoPlay for “${trimmed}”…`));
  setView(page);

  try {
    const result = await api(`/search?q=${encodeURIComponent(trimmed)}`);
    const section = el('section', 'panel search-results');
    const head = el('div', 'panel-head');
    const copy = el('div');
    copy.append(el('p', 'eyebrow', 'KOTOPLAY SEARCH'));
    copy.append(el('h2', 'section-title', `Results for “${trimmed}”`));
    const count = result.items.length;
    copy.append(
      el('p', 'meta', `${count} title${count === 1 ? '' : 's'} · ${result.has_more ? 'more available upstream' : 'public index response'}`),
    );
    head.append(copy);
    head.append(link('button ghost', 'New search', '#/'));
    section.append(head);

    if (result.items.length === 0) {
      const empty = el('div', 'empty');
      empty.append(el('h3', '', 'No title matched that spelling.'));
      empty.append(el('p', '', 'Try the English title, the romaji title, or a shorter phrase.'));
      section.append(empty);
      setView(section);
      return;
    }

    const grid = el('div', 'grid');
    for (const item of result.items) grid.append(posterCard(item));
    section.append(grid);
    setView(section);
  } catch (error) {
    setView(errorState(error, () => go(`#/search?q=${encodeURIComponent(trimmed)}`)));
  }
}

function episodeRangeLabel(first, last) {
  return `Episodes ${first}–${last}`;
}

async function seriesView(routeId, requestedPage) {
  destroyPlayer();
  const page = el('div', 'series-page');
  page.append(loadingState(`Loading ${routeId.replaceAll('-', ' ')}…`));
  setView(page);

  try {
    const series = await api(`/series/${encodeURIComponent(routeId)}`);
    const episodes = Array.isArray(series.episodes) ? series.episodes : [];
    const chunks = Math.max(1, Math.ceil(episodes.length / EPISODE_PAGE_SIZE));
    const pageNumber = Math.min(
      Math.max(1, requestedPage ?? chunks),
      chunks,
    );
    const start = (pageNumber - 1) * EPISODE_PAGE_SIZE;
    const visible = episodes.slice(start, start + EPISODE_PAGE_SIZE);

    const section = el('section', 'panel series');
    const head = el('div', 'series-head');
    head.append(posterElement(series, 'series-poster'));

    const info = el('div', 'series-info');
    info.append(el('p', 'eyebrow', 'KOTOPLAY TITLE'));
    info.append(el('h1', 'section-title', series.title));
    if (series.native && series.native !== series.title) info.append(el('p', 'native', series.native));

    const meta = [series.type, series.year, series.status, series.aired].filter(Boolean);
    const score = formatScore(series.score);
    if (score) meta.push(`★ ${score}`);
    if (series.episodeCount) meta.push(`${series.episodeCount} episodes`);
    info.append(el('p', 'meta', meta.join(' · ')));

    if (series.genres?.length) info.append(el('p', 'genres', series.genres.join(' · ')));
    if (series.synopsis) {
      const synopsis = el('p', 'synopsis', series.synopsis);
      info.append(synopsis);
    }

    const flags = flagRow(series, false);
    if (flags.childNodes.length) info.append(flags);

    const actions = el('div', 'hero-actions');
    const latest = [...episodes].reverse().find((episode) => episode.sub || episode.dub);
    if (latest) {
      const lang = latest.sub ? 'sub' : 'dub';
      const play = link('button primary', `Play episode ${latest.number}`, watchHash(series.routeId, latest, lang));
      actions.append(play);
    }
    const first = episodes.find((episode) => episode.sub || episode.dub);
    if (first && first !== latest) {
      const lang = first.sub ? 'sub' : 'dub';
      actions.append(link('button ghost', 'Start at episode 1', watchHash(series.routeId, first, lang)));
    }
    info.append(actions);

    if (!series.dub) info.append(el('p', 'note-inline', 'No English dub is listed for this title.'));
    head.append(info);
    section.append(head);

    const episodeHead = el('div', 'panel-head episode-head');
    const episodeCopy = el('div');
    episodeCopy.append(el('p', 'eyebrow', 'EPISODE INDEX'));
    episodeCopy.append(el('h2', 'section-title', episodeRangeLabel(start + 1, Math.min(start + EPISODE_PAGE_SIZE, episodes.length))));
    episodeHead.append(episodeCopy);
    episodeHead.append(el('span', 'source-badge', `${episodes.length} episodes`));
    section.append(episodeHead);

    const jump = el('form', 'jump-form');
    const jumpLabel = el('label', '', 'Jump to episode');
    jumpLabel.setAttribute('for', 'jump-episode');
    const jumpInput = el('input');
    jumpInput.id = 'jump-episode';
    jumpInput.type = 'number';
    jumpInput.min = '1';
    jumpInput.max = String(episodes.length);
    jumpInput.placeholder = 'e.g. 42';
    const jumpButton = el('button', 'button ghost', 'Open');
    jumpButton.type = 'submit';
    jump.append(jumpLabel, jumpInput, jumpButton);
    jump.addEventListener('submit', (event) => {
      event.preventDefault();
      const number = Number.parseInt(jumpInput.value, 10);
      const episode = episodes.find((item) => item.number === number);
      if (!episode) {
        jumpInput.setCustomValidity('That episode is not in this title.');
        jumpInput.reportValidity();
        return;
      }
      const lang = episode.sub ? 'sub' : 'dub';
      go(watchHash(series.routeId, episode, lang));
    });
    section.append(jump);

    if (episodes.length === 0) {
      section.append(el('p', 'empty', 'This title has no episodes in the public catalogue.'));
      setView(section);
      return;
    }

    const list = el('div', 'episodes');
    for (const episode of visible) {
      const row = el('article', 'episode');
      const number = el('span', 'episode-number', `EP ${episode.number}`);
      row.append(number);

      const title = el('span', 'episode-title', episode.title || 'Untitled episode');
      row.append(title);

      const actionsWrap = el('div', 'episode-actions');
      if (episode.sub) {
        actionsWrap.append(link('span pill sub', 'SUB', watchHash(series.routeId, episode, 'sub')));
      }
      if (episode.dub) {
        actionsWrap.append(link('span pill dub', 'DUB', watchHash(series.routeId, episode, 'dub')));
      }
      if (!episode.sub && !episode.dub) actionsWrap.append(el('span', 'muted', 'No source'));
      row.append(actionsWrap);
      list.append(row);
    }
    section.append(list);

    if (chunks > 1) {
      const pager = el('div', 'episode-pager');
      pager.append(el('span', 'pager-label', `Page ${pageNumber} of ${chunks}`));
      const buttons = el('div', 'pager-buttons');
      const prev = link('button ghost', '← Newer', `#/series/${encodeURIComponent(series.routeId)}?page=${pageNumber - 1}`);
      const next = link('button ghost', 'Older →', `#/series/${encodeURIComponent(series.routeId)}?page=${pageNumber + 1}`);
      if (pageNumber <= 1) {
        prev.classList.add('disabled');
        prev.removeAttribute('href');
      }
      if (pageNumber >= chunks) {
        next.classList.add('disabled');
        next.removeAttribute('href');
      }
      buttons.append(prev, next);
      pager.append(buttons);
      section.append(pager);
    }

    setView(section);
  } catch (error) {
    setView(errorState(error, () => go(`#/series/${encodeURIComponent(routeId)}`)));
  }
}

function watchHash(routeId, episode, lang) {
  const params = new URLSearchParams({ lang });
  if (episode?.url) params.set('url', episode.url);
  return `#/watch/${encodeURIComponent(routeId)}/${episode.number}?${params.toString()}`;
}

function episodeUrl(routeId, episode, explicit) {
  if (explicit) return explicit;
  return `https://kotoplay.to/watch/${encodeURIComponent(routeId)}/${episode}`;
}

function updateWatchQuery(lang, url) {
  const parsed = parseHash();
  if (parsed.name !== 'watch') return;
  const params = new URLSearchParams({ lang });
  if (url) params.set('url', url);
  history.replaceState(null, '', `#/watch/${encodeURIComponent(parsed.routeId)}/${parsed.episode}?${params.toString()}`);
}

function sourceLabel(payload) {
  const source = payload.sources?.[0];
  const variants = Array.isArray(source?.variants) ? source.variants.length : 0;
  const subtitles = Array.isArray(source?.subtitles) ? source.subtitles.length : 0;
  const parts = [source?.name || 'MegaPlay', source?.type === 'master' ? 'master HLS' : 'HLS'];
  if (variants) parts.push(`${variants} variants`);
  if (subtitles) parts.push(`${subtitles} subtitle${subtitles === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

async function watchView({ routeId, episode, lang, url }) {
  destroyPlayer();
  const generation = ++watchToken;
  const page = el('div', 'watch-page');
  page.append(loadingState(`Resolving episode ${episode} through KotoPlay → MegaPlay…`));
  setView(page);

  const episodeHref = episodeUrl(routeId, episode, url);
  const query = new URLSearchParams({ lang });

  const [sourcesResult, seriesResult] = await Promise.allSettled([
    api('/sources', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episode_url: episodeHref, lang, server: 'default' }),
    }),
    api(`/series/${encodeURIComponent(routeId)}`),
  ]);

  if (generation !== watchToken) return;
  if (sourcesResult.status === 'rejected') {
    setView(errorState(sourcesResult.reason, () => go(`#/watch/${encodeURIComponent(routeId)}/${episode}?${query.toString()}`)));
    return;
  }

  const payload = sourcesResult.value;
  const source = payload.sources?.[0];
  if (!source) {
    setView(errorState(errorObject('NO_HLS_SOURCE', 'No playable HLS source was returned.'), () => render()));
    return;
  }

  const series = seriesResult.status === 'fulfilled' ? seriesResult.value : null;
  const episodeMeta = payload.episode_meta || {};
  const current = series?.episodes?.find((item) => item.number === episode);
  const previous = series?.episodes?.filter((item) => item.number < episode).at(-1);
  const next = series?.episodes?.find((item) => item.number > episode);

  const section = el('section', 'panel watch');
  const head = el('div', 'watch-head');
  const copy = el('div');
  copy.append(el('p', 'eyebrow', `EPISODE ${episode} · ${lang.toUpperCase()}`));
  copy.append(el('h1', 'section-title', payload.title || series?.title || routeId.replaceAll('-', ' ')));
  const metaBits = [
    episodeMeta.title || current?.title,
    episodeMeta.filler ? 'Filler' : null,
    payload.route_id ? 'MegaPlay direct' : null,
  ].filter(Boolean);
  if (metaBits.length) copy.append(el('p', 'meta', metaBits.join(' · ')));
  head.append(copy);

  const sourceBadge = el('span', 'source-badge source-badge-live', sourceLabel(payload));
  head.append(sourceBadge);
  section.append(head);

  const watchRow = el('div', 'watch-row');
  const playerMount = el('div', 'player-mount');
  watchRow.append(playerMount);

  const aside = el('aside', 'watch-aside');
  aside.append(el('p', 'eyebrow', 'SOURCE'));
  aside.append(el('h3', '', 'MegaPlay · direct HLS'));
  aside.append(
    el(
      'p',
      'aside-copy',
      'The player receives only signed relay URLs. The relay adds CORS, preserves byte ranges and serves MPEG-TS under the correct transport type even when upstream names end in .jpg or .html.',
    ),
  );
  const facts = el('dl', 'facts');
  for (const [key, value] of [
    ['Language', lang.toUpperCase()],
    ['Variants', String(source.variants?.length ?? 0)],
    ['Subtitles', String(source.subtitles?.length ?? 0)],
    ['Audio tracks', String(source.audio?.length ?? 0)],
  ]) {
    const row = el('div');
    row.append(el('dt', '', key), el('dd', '', value));
    facts.append(row);
  }
  aside.append(facts);

  const langSwitch = el('div', 'lang-switch');
  const sub = el('button', 'pill sub', 'SUB');
  const dub = el('button', 'pill dub', 'DUB');
  sub.type = 'button';
  dub.type = 'button';
  sub.classList.toggle('active', lang === 'sub');
  dub.classList.toggle('active', lang === 'dub');
  sub.disabled = lang === 'sub';
  dub.disabled = lang === 'dub';
  langSwitch.append(sub, dub);
  aside.append(el('p', 'aside-label', 'Audio / subtitles'), langSwitch);
  watchRow.append(aside);
  section.append(watchRow);

  const nav = el('div', 'watch-nav');
  if (previous) {
    nav.append(link('button ghost', `← Episode ${previous.number}`, watchHash(routeId, previous, previous.sub ? 'sub' : 'dub')));
  }
  nav.append(link('button ghost', 'Series index', `#/series/${encodeURIComponent(routeId)}`));
  if (next) {
    nav.append(link('button ghost', `Episode ${next.number} →`, watchHash(routeId, next, next.sub ? 'sub' : 'dub')));
  }
  section.append(nav);

  const note = el('p', 'note-box');
  note.textContent = payload.note || source.note || '';
  if (note.textContent) section.append(note);

  setView(section);

  let resolvedLang = payload.lang === 'dub' ? 'dub' : 'sub';
  let lastPayload = payload;

  function paintLanguage() {
    sub.classList.toggle('active', resolvedLang === 'sub');
    dub.classList.toggle('active', resolvedLang === 'dub');
    sub.disabled = resolvedLang === 'sub';
    dub.disabled = resolvedLang === 'dub';
  }

  let switching = false;
  async function switchLanguage(requested) {
    if (!requested || requested === resolvedLang || switching) return;
    switching = true;
    player?.setLoading(true, `Switching to ${requested.toUpperCase()}…`);
    try {
      const nextPayload = await api('/sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ episode_url: episodeHref, lang: requested, server: 'default' }),
      });
      const nextSource = nextPayload.sources?.[0];
      if (!nextSource?.relay_url) {
        throw errorObject('NO_HLS_SOURCE', 'No playable source was returned for that language.');
      }
      lastPayload = nextPayload;
      resolvedLang = nextPayload.lang === 'dub' ? 'dub' : 'sub';
      updateWatchQuery(resolvedLang, url);
      paintLanguage();
      sourceBadge.textContent = sourceLabel(nextPayload);
      const factValues = section.querySelectorAll('.facts dd');
      if (factValues[0]) factValues[0].textContent = resolvedLang.toUpperCase();
      if (factValues[1]) factValues[1].textContent = String(nextSource.variants?.length ?? 0);
      if (factValues[2]) factValues[2].textContent = String(nextSource.subtitles?.length ?? 0);
      if (factValues[3]) factValues[3].textContent = String(nextSource.audio?.length ?? 0);
      player?.load({
        url: nextSource.relay_url,
        lang: resolvedLang,
        startAt: player?.getCurrentTime() ?? 0,
        label: `Starting ${nextSource.name || 'MegaPlay'} · ${resolvedLang.toUpperCase()}…`,
      });
    } catch (error) {
      player?.setLoading(false);
      player?.showError(error, () =>
        player?.load({ url: source.relay_url, lang: resolvedLang, label: 'Retrying…' }),
      );
    } finally {
      switching = false;
    }
  }

  sub.addEventListener('click', () => switchLanguage('sub'));
  dub.addEventListener('click', () => switchLanguage('dub'));

  player = createPlayer({
    mount: playerMount,
    onTimeUpdate: () => {},
    onSwapLanguage: switchLanguage,
    onRecover: async (resumeAt) => {
      const fresh = await api('/sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ episode_url: episodeHref, lang: resolvedLang, server: 'default' }),
      });
      const freshSource = fresh.sources?.[0];
      if (!freshSource?.relay_url) throw errorObject('NO_HLS_SOURCE', 'The refreshed source was not playable.');
      lastPayload = fresh;
      player?.load({
        url: freshSource.relay_url,
        lang: resolvedLang,
        startAt: Number.isFinite(resumeAt) ? resumeAt : 0,
        label: 'Refreshed playback links…',
      });
    },
  });

  player.load({
    url: source.relay_url,
    lang: resolvedLang,
    label: `Starting ${source.name || 'MegaPlay'} · ${resolvedLang.toUpperCase()}…`,
  });

}

function render() {
  const route = parseHash();
  if (route.name !== 'watch') watchToken += 1;
  form.classList.toggle('search-active', route.name === 'search');
  if (route.name === 'search') {
    input.value = route.query;
    searchView(route.query);
    return;
  }
  if (route.name === 'series') {
    seriesView(route.routeId, route.page);
    return;
  }
  if (route.name === 'watch') {
    watchView(route);
    return;
  }
  input.value = '';
  homeView();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = input.value.trim();
  if (query) go(`#/search?q=${encodeURIComponent(query)}`);
});

window.addEventListener('hashchange', render);
window.addEventListener('beforeunload', destroyPlayer);
render();
