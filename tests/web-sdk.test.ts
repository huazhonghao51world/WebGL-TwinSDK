import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { uuid } from '@twin/contracts';
import { sha256 } from '../packages/sdk/src/sha256';

describe('web SDK fallbacks for non-secure (plain http LAN) pages', () => {
  it('JS sha256 matches node crypto across block boundaries', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 70000]) {
      const data = new Uint8Array(length).map((_, index) => (index * 31 + length) & 255);
      expect(Buffer.from(sha256(data)).toString('hex')).toBe(createHash('sha256').update(data).digest('hex'));
    }
  });
  it('uuid falls back to a v4 id without crypto.randomUUID', () => {
    const original = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const ids = new Set(Array.from({ length: 200 }, () => uuid()));
      expect(ids.size).toBe(200);
      for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally { Object.defineProperty(globalThis.crypto, 'randomUUID', { value: original, configurable: true }); }
  });
});
