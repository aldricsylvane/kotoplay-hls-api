import { promises as dns } from 'node:dns';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { isPrivateAddress } from './ip.mjs';
import { ApiError, errors } from './errors.mjs';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DNS_TTL_MS = 60_000;
const dnsCache = new Map();

const CURL_EXIT = {
  OK: 0,
  TOO_LARGE: 63,
  TIMEOUT: 28,
  DNS: 6,
  CONNECT: 7,
  TLS: 35,
  PEER_FAILED: 60,
};

let curlPathPromise = null;

function normalizeHostname(hostname) {
  return String(hostname ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function assertAllowedTarget(url, allowedHosts) {
  if (url.protocol !== 'https:') {
    throw errors.invalidInput('Only https URLs can be fetched.');
  }
  if (url.username || url.password) {
    throw errors.invalidInput('URLs with embedded credentials are not allowed.');
  }
  if (url.port && url.port !== '443') {
    throw errors.invalidInput('Only the default https port is allowed.');
  }
  const host = normalizeHostname(url.hostname);
  if (!host || !allowedHosts.includes(host)) {
    throw errors.invalidInput(`Refusing to fetch an unexpected host: ${host || '(none)'}.`);
  }
}

async function assertPublicHost(hostname) {
  const host = normalizeHostname(hostname);
  const cached = dnsCache.get(host);
  if (cached && Date.now() - cached.at < DNS_TTL_MS) {
    if (cached.error) throw cached.error;
    return;
  }

  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    const error = errors.upstreamFailure(`Could not resolve ${host}.`);
    dnsCache.set(host, { at: Date.now(), error });
    throw error;
  }

  if (!addresses.length) {
    const error = errors.upstreamFailure(`Could not resolve ${host}.`);
    dnsCache.set(host, { at: Date.now(), error });
    throw error;
  }

  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    const error = errors.invalidInput(
      `Refusing to fetch ${host} because it resolves to a private, loopback or link-local address.`,
    );
    dnsCache.set(host, { at: Date.now(), error });
    throw error;
  }

  dnsCache.set(host, { at: Date.now(), error: null });
}

function escapeCurlConfigValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function runCurl(args, stdin, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('curl', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ spawnError: error });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ timedOut: true });
    }, timeoutMs + 2_000);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < 16_384) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 4_096) stderr += chunk.toString('utf8');
    });
    child.stdin.on('error', () => {});
    child.on('error', (error) => finish({ spawnError: error }));
    child.on('close', (code, signal) => finish({ code, signal, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

async function detectCurl() {
  if (!curlPathPromise) {
    curlPathPromise = (async () => {
      const result = await runCurl(['--version'], '', 5_000);
      if (result.code === 0) return true;
      return false;
    })();
  }
  return curlPathPromise;
}

function parseHeaderDump(text) {
  const blocks = [];
  let current = null;

  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('HTTP/')) {
      current = { statusLine: line, headers: new Map() };
      blocks.push(current);
      continue;
    }
    if (!current || line.length === 0) continue;
    const colon = line.indexOf(':');
    if (colon > 0) {
      current.headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
    }
  }

  const last = blocks[blocks.length - 1];
  if (!last) return null;
  return {
    status: Number.parseInt(last.statusLine.split(/\s+/)[1], 10),
    headers: last.headers,
  };
}

async function curlRequest(target, { headers, timeoutMs, maxBytes }) {
  const directory = await mkdtemp(join(tmpdir(), 'cnoto-hls-'));
  const bodyPath = join(directory, 'body');
  const headerPath = join(directory, 'headers');

  try {
    const args = [
      '--silent',
      '--show-error',
      '--globoff',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '--max-redirs',
      '0',
      '--connect-timeout',
      String(Math.max(1, Math.min(10, Math.ceil(timeoutMs / 1000)))),
      '--max-time',
      String(Math.max(1, Math.ceil(timeoutMs / 1000))),
      '--max-filesize',
      String(maxBytes),
      '--user-agent',
      USER_AGENT,
      '--header',
      'accept-language: en-US,en;q=0.9',
    ];

    for (const [name, value] of Object.entries(headers)) {
      args.push('--header', `${name}: ${value}`);
    }

    args.push(
      '--dump-header',
      headerPath,
      '--output',
      bodyPath,
      '--write-out',
      '%{http_code}',
      '--config',
      '-',
    );

    const config = `url = "${escapeCurlConfigValue(target.href)}"\n`;
    const result = await runCurl(args, config, timeoutMs);

    if (result.spawnError) {
      throw errors.upstreamFailure('curl could not be started for the upstream request.');
    }
    if (result.timedOut || result.code === CURL_EXIT.TIMEOUT) {
      throw errors.timeout(`The request to ${target.host} timed out.`);
    }
    if (result.code === CURL_EXIT.DNS || result.code === CURL_EXIT.CONNECT || result.code === CURL_EXIT.TLS) {
      throw errors.upstreamFailure(`The connection to ${target.host} failed.`);
    }
    if (result.code === CURL_EXIT.PEER_FAILED) {
      throw errors.upstreamFailure(`The TLS handshake with ${target.host} was rejected.`);
    }
    if (result.code === CURL_EXIT.TOO_LARGE) {
      throw errors.upstreamFailure('The upstream response was larger than the allowed limit.');
    }
    if (result.code !== CURL_EXIT.OK) {
      throw errors.upstreamFailure(`The request to ${target.host} failed (curl exit ${result.code}).`);
    }

    let headerText = '';
    try {
      headerText = await readFile(headerPath, 'utf8');
    } catch {
      headerText = '';
    }

    const parsed = parseHeaderDump(headerText);
    const statusFromWriteOut = Number.parseInt(String(result.stdout).trim(), 10);
    const status = Number.isInteger(parsed?.status)
      ? parsed.status
      : Number.isInteger(statusFromWriteOut)
        ? statusFromWriteOut
        : 0;

    let body = '';
    try {
      const raw = await readFile(bodyPath);
      if (raw.byteLength > maxBytes) {
        throw errors.upstreamFailure('The upstream response was larger than the allowed limit.');
      }
      body = raw.toString('utf8');
    } catch (error) {
      if (error instanceof ApiError) throw error;
      body = '';
    }

    return {
      status,
      headers: parsed?.headers ?? new Map(),
      body,
      url: target.href,
    };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function readCappedBody(response, maxBytes) {
  if (!response.body) return { text: '', truncated: false };

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        truncated = true;
        break;
      }

      chunks.push(value);
      total += value.byteLength;
    }
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw errors.timeout('The upstream response timed out while being read.');
    }
    throw errors.upstreamFailure('The upstream response could not be read.');
  } finally {
    reader.cancel().catch(() => {});
  }

  if (truncated) {
    throw errors.upstreamFailure('The upstream response was larger than the allowed limit.');
  }

  return {
    text: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8'),
    truncated,
  };
}

async function fetchRequest(target, { headers, timeoutMs, maxBytes, accept }) {
  let response;
  try {
    response = await fetch(target, {
      redirect: 'manual',
      headers: {
        'user-agent': USER_AGENT,
        accept,
        'accept-language': 'en-US,en;q=0.9',
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw errors.timeout(`The request to ${target.host} timed out.`);
    }
    throw errors.upstreamFailure(`The request to ${target.host} failed.`);
  }

  const body = await readCappedBody(response, maxBytes);
  return {
    status: response.status,
    headers: response.headers,
    body: body.text,
    truncated: body.truncated,
    url: target.href,
  };
}

export async function safeGet(
  input,
  {
    allowedHosts,
    headers = {},
    timeoutMs = 20_000,
    maxBytes = 4 * 1024 * 1024,
    redirectLimit = 4,
    accept = '*/*',
  } = {},
) {
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) {
    throw new Error('safeGet requires a non-empty allowedHosts list');
  }

  let current;
  try {
    current = input instanceof URL ? new URL(input.href) : new URL(String(input));
  } catch {
    throw errors.upstreamFailure('An upstream URL was invalid.');
  }

  const useCurl = await detectCurl();

  for (let hop = 0; hop <= redirectLimit; hop += 1) {
    assertAllowedTarget(current, allowedHosts);
    await assertPublicHost(current.hostname);

    const response = useCurl
      ? await curlRequest(current, { headers, timeoutMs, maxBytes })
      : await fetchRequest(current, { headers, timeoutMs, maxBytes, accept });

    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    const location = response.headers.get('location');
    if (!location) {
      throw errors.upstreamFailure(`The request to ${current.host} redirected without a location.`);
    }

    let next;
    try {
      next = new URL(location, current);
    } catch {
      throw errors.upstreamFailure(`The request to ${current.host} redirected to an invalid URL.`);
    }
    assertAllowedTarget(next, allowedHosts);
    current = next;
  }

  throw errors.upstreamFailure('The upstream service redirected too many times.');
}

export function parseUpstreamJson(response, context) {
  try {
    return JSON.parse(response.body);
  } catch {
    throw errors.upstreamFailure(`${context} returned invalid JSON.`);
  }
}

export function assertUpstreamOk(response, { context, notFound = 'UPSTREAM_FAILURE', notFoundMessage }) {
  const { status } = response;
  if (status >= 200 && status < 300) return;

  if (status === 401 || status === 403) {
    throw errors.playbackAccessRequired(`${context} refused access (HTTP ${status}).`);
  }

  if (status === 404) {
    if (notFound === 'EPISODE_NOT_FOUND') {
      throw errors.episodeNotFound(notFoundMessage || 'The episode could not be found upstream.');
    }
    if (notFound === 'NO_HLS_SOURCE') {
      throw errors.noHlsSource(notFoundMessage || 'No HLS source was found for this episode.');
    }
    throw errors.upstreamFailure(`${context} returned HTTP 404.`);
  }

  if (status === 408) throw errors.timeout(`${context} timed out.`);
  if (status === 429) throw errors.upstreamFailure(`${context} is rate limiting requests (HTTP 429).`);
  if (status >= 500) throw errors.upstreamFailure(`${context} returned HTTP ${status}.`);

  throw errors.upstreamFailure(`${context} returned an unexpected HTTP ${status}.`);
}
