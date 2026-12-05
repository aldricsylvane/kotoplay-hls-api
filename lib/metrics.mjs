export function createMetrics({ now = Date.now } = {}) {
  const startedAt = now();
  const counters = new Map();
  const latencies = new Map();

  return {
    inc(name, by = 1) {
      counters.set(name, (counters.get(name) ?? 0) + by);
    },
    observe(name, ms) {
      const values = latencies.get(name) ?? [];
      values.push(ms);
      if (values.length > 512) values.splice(0, values.length - 512);
      latencies.set(name, values);
    },
    snapshot(extra = {}) {
      const latency = {};
      for (const [name, values] of latencies) {
        const sorted = [...values].sort((a, b) => a - b);
        const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
        latency[name] = {
          count: sorted.length,
          p50_ms: sorted.length ? Math.round(pick(0.5)) : 0,
          p95_ms: sorted.length ? Math.round(pick(0.95)) : 0,
        };
      }
      return {
        uptime_seconds: Math.round((now() - startedAt) / 1000),
        counters: Object.fromEntries(counters),
        latency,
        ...extra,
      };
    },
  };
}
