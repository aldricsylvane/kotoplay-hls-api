import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenCodec } from '../lib/tokens.mjs';

test('signs and decodes manifest, segment and subtitle relay kinds', () => {
  const codec = createTokenCodec({ secret: 'test-secret', ttlMs: 60_000 });
  for (const kind of ['manifest', 'segment', 'subtitle']) {
    const token = codec.encode('https://media.example.com/a.ts', kind);
    const decoded = codec.decode(token);
    assert.equal(decoded.url, 'https://media.example.com/a.ts');
    assert.equal(decoded.kind, kind);
  }
});

test('rejects tampered and expired tokens', () => {
  const codec = createTokenCodec({ secret: 'test-secret', ttlMs: 60_000 });
  const token = codec.encode('https://media.example.com/master.m3u8', 'manifest');
  assert.equal(codec.decode(`${token.slice(0, -1)}A`), null);
  assert.equal(codec.decode('not-a-token'), null);

  const expired = createTokenCodec({ secret: 'test-secret', ttlMs: -1 });
  assert.equal(expired.decode(expired.encode('https://media.example.com/a.ts', 'segment')), null);
});
