export function createSemaphore(max) {
  let active = 0;
  const queue = [];

  async function acquire() {
    if (active < max) {
      active += 1;
      return;
    }
    await new Promise((resolve) => queue.push(resolve));
    active += 1;
  }

  function release() {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  }

  return {
    async run(fn) {
      await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },
    active() {
      return active;
    },
    waiting() {
      return queue.length;
    },
  };
}

const RETRYABLE = new Set(['UPSTREAM_FAILURE', 'TIMEOUT']);

export async function withRetry(fn, { attempts = 2, delayMs = 120, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!RETRYABLE.has(error?.code) || attempt === attempts - 1) throw error;
      await sleep(delayMs * (attempt + 1));
    }
  }
  throw lastError;
}

export function createRateLimiter({ limit = 600, windowMs = 60_000, now = Date.now } = {}) {
  const windows = new Map();

  return function take(key) {
    const at = now();
    let entry = windows.get(key);

    if (!entry || entry.resetAt <= at) {
      entry = { count: 0, resetAt: at + windowMs };
      windows.set(key, entry);
    }

    if (entry.count >= limit) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((entry.resetAt - at) / 1000)) };
    }

    entry.count += 1;

    if (windows.size > 5000) {
      for (const [id, window] of windows) {
        if (window.resetAt <= at) windows.delete(id);
      }
    }

    return { allowed: true, retryAfter: 0 };
  };
}
