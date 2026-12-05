export function createTtlCache({ ttlMs = 30_000, maxEntries = 500, now = Date.now } = {}) {
  const store = new Map();
  const inflight = new Map();

  function get(key) {
    const entry = store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      store.delete(key);
      return undefined;
    }
    store.delete(key);
    store.set(key, entry);
    return entry.value;
  }

  function set(key, value) {
    store.delete(key);
    store.set(key, { value, expiresAt: now() + ttlMs });
    while (store.size > maxEntries) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
  }

  async function wrap(key, loader) {
    const hit = get(key);
    if (hit !== undefined) return { value: hit, cached: true };

    const pending = inflight.get(key);
    if (pending) return { value: await pending, cached: true };

    const promise = (async () => {
      try {
        const value = await loader();
        set(key, value);
        return value;
      } catch (error) {
        store.delete(key);
        throw error;
      } finally {
        inflight.delete(key);
      }
    })();

    inflight.set(key, promise);
    return { value: await promise, cached: false };
  }

  return {
    get,
    set,
    wrap,
    clear() {
      store.clear();
      inflight.clear();
    },
    size() {
      return store.size;
    },
  };
}
