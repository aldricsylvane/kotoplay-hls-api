const Hls = window.Hls;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  return (
    {
      play: '▶',
      pause: '❚❚',
      volume: '🔊',
      muted: '🔇',
      pip: 'PiP',
      fullscreen: '⛶',
      exitFullscreen: '⤢',
    }[name] ?? name
  );
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`;
}

function menu(label, className) {
  const details = el('details', `menu ${className ?? ''}`);
  const summary = el('summary', 'menu-button', label);
  const list = el('div', 'menu-list');
  details.append(summary, list);
  return { details, list, summary };
}

function optionButton(label, active, onSelect) {
  const button = el('button', active ? 'menu-item active' : 'menu-item', label);
  button.type = 'button';
  button.addEventListener('click', onSelect);
  return button;
}

function menuHeading(text) {
  return el('div', 'menu-heading', text);
}

const FLAG_CODES = {
  af: 'za',
  ar: 'sa',
  bg: 'bg',
  bn: 'bd',
  ca: 'es',
  cs: 'cz',
  da: 'dk',
  de: 'de',
  el: 'gr',
  en: 'us',
  es: 'es',
  et: 'ee',
  fa: 'ir',
  fi: 'fi',
  fr: 'fr',
  he: 'il',
  hi: 'in',
  hr: 'hr',
  hu: 'hu',
  id: 'id',
  is: 'is',
  it: 'it',
  ja: 'jp',
  ko: 'kr',
  lt: 'lt',
  lv: 'lv',
  ml: 'in',
  ms: 'my',
  nl: 'nl',
  no: 'no',
  pl: 'pl',
  pt: 'pt',
  ro: 'ro',
  ru: 'ru',
  sk: 'sk',
  sl: 'si',
  sr: 'rs',
  sv: 'se',
  sw: 'ke',
  ta: 'in',
  te: 'in',
  th: 'th',
  tl: 'ph',
  tr: 'tr',
  uk: 'ua',
  ur: 'pk',
  vi: 'vn',
  zh: 'cn',
  ara: 'sa',
  baq: 'es',
  cat: 'es',
  chi: 'cn',
  cze: 'cz',
  dan: 'dk',
  dut: 'nl',
  eng: 'us',
  fil: 'ph',
  fin: 'fi',
  fre: 'fr',
  gal: 'es',
  ger: 'de',
  gre: 'gr',
  heb: 'il',
  hun: 'hu',
  ind: 'id',
  ita: 'it',
  jpn: 'jp',
  kor: 'kr',
  may: 'my',
  nor: 'no',
  pol: 'pl',
  por: 'pt',
  rum: 'ro',
  rus: 'ru',
  spa: 'es',
  swe: 'se',
  tha: 'th',
  tur: 'tr',
  ukr: 'ua',
  vie: 'vn',
};

function flagCode(lang, label) {
  return FLAG_CODES[String(lang ?? '').toLowerCase()] ?? (/latin/i.test(label) ? 'mx' : null);
}

function flagEmoji(code) {
  if (!code) return '🌐';
  return String(code)
    .toUpperCase()
    .replace(/./g, (char) => String.fromCodePoint(127397 + char.charCodeAt()));
}

function flagImage(lang, label) {
  const code = flagCode(lang, label);
  const flag = el('span', 'lang-flag');
  if (!code || label === 'Off') {
    flag.textContent = label === 'Off' ? '' : flagEmoji(code);
    return flag;
  }
  const image = document.createElement('img');
  image.src = `https://flagcdn.com/w40/${code}.png`;
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => {
    image.remove();
    flag.textContent = flagEmoji(code);
  });
  flag.append(image);
  return flag;
}

function languageButton(label, lang, active, onSelect) {
  const button = el('button', active ? 'menu-item lang-item active' : 'menu-item lang-item');
  button.type = 'button';
  button.title = label;
  button.append(
    flagImage(lang, label),
    el('span', 'lang-label', label),
    el('span', 'lang-check', active ? '✓' : ''),
  );
  button.addEventListener('click', onSelect);
  return button;
}

export function createPlayer({ mount, onTimeUpdate, onSwapLanguage, onRecover }) {
  const shell = el('div', 'player');
  shell.tabIndex = 0;

  const video = el('video');
  video.playsInline = true;
  video.preload = 'metadata';

  const loading = el('div', 'player-loading');
  const loadingLabel = el('p', '', 'Resolving player session…');
  loading.append(el('div', 'spinner'), loadingLabel);

  const errorBox = el('div', 'player-error');
  errorBox.hidden = true;
  const errorText = el('p', 'player-error-text');
  const errorRetry = el('button', 'primary', 'Retry');
  errorRetry.type = 'button';
  errorBox.append(errorText, errorRetry);

  const bigPlay = el('button', 'big-play', '▶');
  bigPlay.type = 'button';
  bigPlay.hidden = true;

  const controls = el('div', 'player-controls');
  const seek = el('input', 'seek');
  seek.type = 'range';
  seek.min = '0';
  seek.max = '1000';
  seek.value = '0';
  seek.step = '1';
  seek.setAttribute('aria-label', 'Seek');

  const row = el('div', 'control-row');

  const playButton = el('button', 'control', icon('play'));
  playButton.type = 'button';
  playButton.setAttribute('aria-label', 'Play or pause');

  const timeLabel = el('span', 'time', '0:00 / 0:00');
  const spacer = el('span', 'spacer');

  const muteButton = el('button', 'control', icon('volume'));
  muteButton.type = 'button';
  muteButton.setAttribute('aria-label', 'Mute');

  const volume = el('input', 'volume');
  volume.type = 'range';
  volume.min = '0';
  volume.max = '1';
  volume.step = '0.05';
  volume.value = '1';
  volume.setAttribute('aria-label', 'Volume');

  const captions = menu('CC');
  const audio = menu('Audio', 'audio-menu');
  const quality = menu('Auto', 'quality-menu');

  const languageSwitch = el('div', 'player-lang');
  const subButton = el('button', 'control text', 'SUB');
  const dubButton = el('button', 'control text', 'DUB');
  subButton.type = 'button';
  dubButton.type = 'button';

  const pipButton = el('button', 'control', icon('pip'));
  pipButton.type = 'button';
  pipButton.setAttribute('aria-label', 'Picture in picture');

  const fullscreenButton = el('button', 'control', icon('fullscreen'));
  fullscreenButton.type = 'button';
  fullscreenButton.setAttribute('aria-label', 'Fullscreen');

  row.append(
    playButton,
    timeLabel,
    spacer,
    muteButton,
    volume,
    captions.details,
    audio.details,
    quality.details,
    languageSwitch,
    pipButton,
    fullscreenButton,
  );
  languageSwitch.append(subButton, dubButton);
  controls.append(seek, row);

  shell.append(video, loading, errorBox, bigPlay, controls);
  mount.replaceChildren(shell);

  let hls = null;
  let currentLang = 'sub';
  let lastTime = 0;
  let recoveries = 0;
  let lastRecoveryAt = 0;

  function setLoading(isLoading, label) {
    loading.hidden = !isLoading;
    if (label) loadingLabel.textContent = label;
  }

  function showError(error, onRetry) {
    errorText.textContent = `${error.code ?? 'PLAYER_ERROR'} — ${error.message}`;
    errorBox.hidden = false;
    errorRetry.onclick = () => {
      errorBox.hidden = true;
      onRetry();
    };
  }

  function clearError() {
    errorBox.hidden = true;
  }

  function syncPlayButton() {
    playButton.textContent = video.paused ? icon('play') : icon('pause');
    playButton.setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
  }

  function syncTime() {
    const duration = video.duration;
    timeLabel.textContent = `${formatTime(video.currentTime)} / ${formatTime(duration)}`;
    if (Number.isFinite(duration) && duration > 0) {
      const played = (video.currentTime / duration) * 100;
      seek.value = String(Math.round(played * 10));
      seek.style.setProperty('--played', `${Math.min(100, played).toFixed(1)}%`);
    }
    lastTime = video.currentTime;
    onTimeUpdate?.(video.currentTime);
  }

  function syncBuffer() {
    const duration = video.duration;
    let fraction = 0;
    if (Number.isFinite(duration) && duration > 0 && video.buffered.length > 0) {
      fraction = (video.buffered.end(video.buffered.length - 1) / duration) * 100;
    }
    seek.style.setProperty('--buffered', `${Math.min(100, fraction).toFixed(1)}%`);
  }

  function syncLanguageButtons(lang) {
    currentLang = lang;
    subButton.classList.toggle('active', lang === 'sub');
    dubButton.classList.toggle('active', lang === 'dub');
  }

  function selectEnglishSubtitles() {
    const tracks = hls?.subtitleTracks ?? [];
    if (tracks.length === 0) return;
    if (hls.subtitleDisplay === false) hls.subtitleDisplay = true;
    if (hls.subtitleTrack !== -1) return;
    const index = tracks.findIndex((track) =>
      /english|\beng\b/i.test(`${track.name ?? ''} ${track.lang ?? ''}`),
    );
    if (index >= 0) hls.subtitleTrack = index;
  }

  function buildSubtitleMenu() {
    captions.list.replaceChildren();
    const tracks = hls?.subtitleTracks ?? [];
    if (tracks.length === 0) {
      captions.details.hidden = true;
      captions.summary.textContent = 'CC';
      captions.summary.title = 'No subtitle tracks (hardsub video)';
      return;
    }
    captions.details.hidden = false;

    captions.list.append(menuHeading('Subtitles'));
    captions.list.append(
      languageButton('Off', '', hls.subtitleDisplay === false, () => {
        hls.subtitleDisplay = false;
        captions.details.open = false;
        buildSubtitleMenu();
      }),
    );

    tracks.forEach((track, index) => {
      const active = hls.subtitleTrack === index && hls.subtitleDisplay !== false;
      const label = track.name || track.lang || `Track ${index + 1}`;
      captions.list.append(
        languageButton(label, track.lang, active, () => {
          hls.subtitleDisplay = true;
          hls.subtitleTrack = index;
          captions.details.open = false;
          buildSubtitleMenu();
        }),
      );
    });

    const active =
      hls.subtitleDisplay !== false && hls.subtitleTrack >= 0
        ? tracks[hls.subtitleTrack]
        : null;
    captions.summary.textContent = 'CC';
    captions.summary.title = active
      ? `Subtitles: ${active.name || active.lang}`
      : 'Subtitles off';
  }

  function buildQualityMenu() {
    quality.list.replaceChildren();
    const levels = hls?.levels ?? [];
    if (levels.length <= 1) {
      quality.details.hidden = true;
      return;
    }
    quality.details.hidden = false;

    quality.list.append(menuHeading('Quality'));

    const auto = hls.autoLevelEnabled;

    quality.list.append(
      optionButton('Auto', auto, () => {
        hls.currentLevel = -1;
        quality.details.open = false;
        quality.summary.textContent = 'Auto';
      }),
    );

    levels.forEach((level, index) => {
      const label = level.height
        ? `${level.height}p${level.bitrate ? ` · ${(level.bitrate / 1_000_000).toFixed(1)} Mbps` : ''}`
        : `${Math.round(level.bitrate / 1000)} kbps`;
      quality.list.append(
        optionButton(label, !auto && hls.currentLevel === index, () => {
          hls.currentLevel = index;
          quality.details.open = false;
          quality.summary.textContent = level.height ? `${level.height}p` : 'Auto';
        }),
      );
    });

    if (auto) {
      quality.summary.textContent = 'Auto';
    } else {
      const level = levels[hls.currentLevel];
      quality.summary.textContent = level?.height ? `${level.height}p` : 'Auto';
    }
  }

  function buildAudioMenu() {
    audio.list.replaceChildren();
    const tracks = hls?.audioTracks ?? [];
    if (tracks.length === 0) {
      audio.details.hidden = true;
      audio.summary.textContent = 'Audio';
      audio.summary.title = 'No separate audio tracks';
      return;
    }
    audio.details.hidden = false;
    audio.list.append(menuHeading('Audio'));
    const selectedAudio = hls.audioTrack >= 0 ? hls.audioTrack : 0;

    tracks.forEach((track, index) => {
      const label = [track.name, track.lang].filter(Boolean).join(' · ') || `Track ${index + 1}`;
      audio.list.append(
        languageButton(label, track.lang, selectedAudio === index, () => {
          hls.audioTrack = index;
          audio.details.open = false;
          buildAudioMenu();
        }),
      );
    });

    const active = tracks[selectedAudio];
    audio.summary.textContent = 'Audio';
    audio.summary.title = active
      ? `Audio: ${active.name || active.lang}`
      : 'Audio tracks';
  }

  function destroyHls() {
    if (hls) {
      hls.destroy();
      hls = null;
    }
    video.removeAttribute('src');
    video.load();
  }

  function create(url, startAtSeconds) {
    if (!Hls) {
      setLoading(false);
      showError(
        { code: 'PLAYER_UNAVAILABLE', message: 'hls.js did not load. Reload the page.' },
        () => {},
      );
      return;
    }
    if (!Hls.isSupported()) {
      setLoading(false);
      showError(
        { code: 'PLAYER_UNSUPPORTED', message: 'This browser cannot play HLS with hls.js.' },
        () => {},
      );
      return;
    }

    const events = Hls.Events;
    let startPosition = startAtSeconds > 0 ? startAtSeconds : 0;

    const loadEntry = (sourceUrl, lang, nextStart) => {
      setLoading(true);
      clearError();
      destroyHls();
      syncLanguageButtons(lang ?? currentLang);
      startPosition = Number.isFinite(nextStart) && nextStart > 0 ? nextStart : 0;
      create(sourceUrl, startPosition);
    };

    hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: 120,
      maxBufferLength: 30,
      manifestLoadingTimeOut: 20_000,
      fragLoadingTimeOut: 30_000,
    });

    hls.on(events.MANIFEST_PARSED, () => {
      setLoading(false);
      buildQualityMenu();
      buildAudioMenu();
      selectEnglishSubtitles();
      buildSubtitleMenu();
      video.currentTime = Math.min(startPosition, video.duration || startPosition);
      video.play().catch(() => {
        bigPlay.hidden = false;
      });
    });

    hls.on(events.LEVEL_SWITCHED, buildQualityMenu);
    hls.on(events.SUBTITLE_TRACKS_UPDATED, () => {
      selectEnglishSubtitles();
      buildSubtitleMenu();
    });
    hls.on(events.AUDIO_TRACKS_UPDATED, buildAudioMenu);

    hls.on(events.ERROR, (_event, data) => {
      if (!data.fatal) return;

      const now = Date.now();
      if (now - lastRecoveryAt > 60_000) recoveries = 0;

      if (
        data.type === Hls.ErrorTypes.NETWORK_ERROR &&
        onRecover &&
        recoveries < 8 &&
        now - lastRecoveryAt > 3_000
      ) {
        recoveries += 1;
        lastRecoveryAt = now;
        destroyHls();
        setLoading(true, 'Refreshing playback…');
        Promise.resolve(onRecover(lastTime)).catch((error) => {
          setLoading(false);
          showError(error, () => loadEntry(url, currentLang, lastTime));
        });
        return;
      }

      setLoading(false);
      const code =
        data.type === Hls.ErrorTypes.NETWORK_ERROR
          ? 'NETWORK_ERROR'
          : data.type === Hls.ErrorTypes.MEDIA_ERROR
            ? 'MEDIA_ERROR'
            : 'PLAYER_ERROR';
      showError(
        {
          code,
          message: data.details
            ? `Playback failed (${data.details}). Refreshing the playback links may fix it.`
            : 'Playback failed. Refreshing the playback links may fix it.',
        },
        () => loadEntry(url, currentLang, lastTime),
      );
    });

    hls.loadSource(url);
    hls.attachMedia(video);
    setLoading(true);
  }

  function load({ url, lang, startAt, label }) {
    if (!url) {
      showError({ code: 'NO_SOURCE', message: 'No playback source was returned.' }, () => {});
      return;
    }

    const resumeAt = hls ? (video.currentTime > 0 ? video.currentTime : lastTime) : startAt;
    syncLanguageButtons(lang ?? currentLang);
    setLoading(true, label);
    clearError();
    destroyHls();
    create(url, Number.isFinite(resumeAt) ? resumeAt : 0);
  }

  function togglePlay() {
    if (video.paused || video.ended) {
      video.play().catch(() => {
        bigPlay.hidden = false;
      });
    } else {
      video.pause();
    }
  }

  video.addEventListener('click', togglePlay);
  bigPlay.addEventListener('click', () => {
    bigPlay.hidden = true;
    video.play().catch(() => {});
  });
  video.addEventListener('play', () => {
    syncPlayButton();
    bigPlay.hidden = true;
  });
  video.addEventListener('pause', syncPlayButton);
  video.addEventListener('timeupdate', () => {
    syncTime();
    syncBuffer();
    if (!video.paused && video.readyState >= 2 && !loading.hidden) setLoading(false);
  });
  video.addEventListener('durationchange', syncTime);
  video.addEventListener('progress', syncBuffer);
  video.addEventListener('waiting', () => setLoading(true, 'Buffering…'));
  video.addEventListener('playing', () => setLoading(false));
  video.addEventListener('canplay', () => setLoading(false));
  video.addEventListener('volumechange', () => {
    muteButton.textContent = video.muted || video.volume === 0 ? icon('muted') : icon('volume');
    volume.value = String(video.muted ? 0 : video.volume);
  });

  playButton.addEventListener('click', togglePlay);

  seek.addEventListener('input', () => {
    const duration = video.duration;
    if (Number.isFinite(duration) && duration > 0) {
      video.currentTime = (Number(seek.value) / 1000) * duration;
    }
  });

  muteButton.addEventListener('click', () => {
    video.muted = !video.muted;
  });

  volume.addEventListener('input', () => {
    const value = Number(volume.value);
    video.volume = value;
    video.muted = value === 0;
  });

  subButton.addEventListener('click', () => {
    if (currentLang !== 'sub') onSwapLanguage?.('sub');
  });
  dubButton.addEventListener('click', () => {
    if (currentLang !== 'dub') onSwapLanguage?.('dub');
  });

  pipButton.addEventListener('click', async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      // PiP is unavailable in this browser; the button does nothing.
    }
  });

  fullscreenButton.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await shell.requestFullscreen();
    } catch {
      // Fullscreen was refused; keep the inline player.
    }
  });

  document.addEventListener('fullscreenchange', () => {
    fullscreenButton.textContent = document.fullscreenElement
      ? icon('exitFullscreen')
      : icon('fullscreen');
  });

  shell.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLInputElement) return;

    switch (event.key) {
      case ' ':
      case 'k':
        event.preventDefault();
        togglePlay();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 5);
        break;
      case 'ArrowRight':
        event.preventDefault();
        video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 5);
        break;
      case 'ArrowUp':
        event.preventDefault();
        video.volume = Math.min(1, video.volume + 0.05);
        break;
      case 'ArrowDown':
        event.preventDefault();
        video.volume = Math.max(0, video.volume - 0.05);
        break;
      case 'm':
        video.muted = !video.muted;
        break;
      case 'f':
        fullscreenButton.click();
        break;
    }
  });

  document.addEventListener('click', (event) => {
    for (const details of shell.querySelectorAll('details.menu')) {
      if (!details.contains(event.target)) details.open = false;
    }
  });

  function destroy() {
    destroyHls();
    shell.remove();
  }

  function getSubtitle() {
    const tracks = hls?.subtitleTracks ?? [];
    if (tracks.length === 0) return null;
    const index = hls.subtitleTrack >= 0 ? hls.subtitleTrack : 0;
    const track = tracks[index];
    if (!track) return null;
    return {
      index,
      name: track.name || track.lang || `Track ${index + 1}`,
      lang: track.lang ?? '',
    };
  }

  return {
    load,
    destroy,
    showError,
    clearError,
    setLoading,
    pause: () => video.pause(),
    play: () => video.play().catch(() => {}),
    getCurrentTime: () => video.currentTime,
    getSubtitle,
  };
}
