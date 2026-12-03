import { describe, expect, it } from 'vitest';

import type { WallItem } from '../source/types';
import { appendShuffled, hashString, seededRandom, seededShuffle } from './shuffle';

function item(id: string): WallItem {
  return {
    id: id.repeat(40).slice(0, 40),
    w: 100,
    h: 100,
    n: `${id}.jpg`,
    rt: 'G',
    st: 0,
    fav: false,
    tags: [],
    mtime: 0,
  };
}

describe('hashString', () => {
  it('is stable and case-sensitive', () => {
    expect(hashString('kanalib')).toBe(hashString('kanalib'));
    expect(hashString('kanalib')).not.toBe(hashString('Kanalib'));
    expect(hashString('')).toBe(0x811c9dc5);
  });
});

describe('seededRandom', () => {
  it('is deterministic and stays in [0, 1)', () => {
    const first = seededRandom(42);
    const second = seededRandom(42);
    for (let index = 0; index < 16; index += 1) {
      const value = first();
      expect(value).toBe(second());
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe('seededShuffle', () => {
  it('returns a new deterministic permutation without mutating input', () => {
    const input = ['a', 'b', 'c', 'd', 'e'];
    const once = seededShuffle(input, 7);
    const twice = seededShuffle(input, 7);
    expect(once).toEqual(twice);
    expect(once).not.toBe(input);
    expect([...once].sort()).toEqual([...input].sort());
    expect(input).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('appendShuffled keeps the prefix stable and appends a seeded tail', () => {
    const previous = [item('1'), item('2')];
    const incoming = [item('3'), item('4'), item('5')];
    const merged = appendShuffled(previous, incoming, 9);
    expect(merged.slice(0, 2)).toEqual(previous);
    expect(merged.slice(2).map((entry) => entry.id)).toEqual(
      seededShuffle(incoming, 9 + incoming.length).map((entry) => entry.id),
    );
    expect(appendShuffled(previous, [], 9)).toEqual(previous);
  });
});
