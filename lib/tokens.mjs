import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const DEFAULT_TOKEN_TTL_MS = 10 * 60 * 1000;

export function createTokenCodec({ secret, ttlMs = DEFAULT_TOKEN_TTL_MS } = {}) {
  const key = secret ? Buffer.from(secret, 'utf8') : randomBytes(32);

  function sign(payload) {
    return createHmac('sha256', key).update(payload).digest('base64url').slice(0, 22);
  }

  return {
    encode(value, kind = 'segment') {
      const payload = Buffer.from(
        JSON.stringify({ v: value, e: Date.now() + ttlMs, k: kind }),
        'utf8',
      ).toString('base64url');
      return `${payload}.${sign(payload)}`;
    },

    decode(token) {
      if (typeof token !== 'string' || token.length === 0 || token.length > 8192) {
        return null;
      }
      const dot = token.lastIndexOf('.');
      if (dot <= 0) return null;

      const payload = token.slice(0, dot);
      const signature = token.slice(dot + 1);
      const expected = sign(payload);
      if (
        signature.length !== expected.length ||
        !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
      ) {
        return null;
      }

      let data;
      try {
        data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      } catch {
        return null;
      }

      if (!data || typeof data.v !== 'string' || !Number.isFinite(data.e)) return null;
      if (data.e < Date.now()) return null;
      const kind = ['manifest', 'segment', 'subtitle', 'audio'].includes(data.k)
        ? data.k
        : 'segment';
      return { url: data.v, kind };
    },
  };
}
