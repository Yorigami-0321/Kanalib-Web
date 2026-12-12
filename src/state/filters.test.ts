import { describe, expect, it } from 'vitest';

import type { SearchRecord, WallItem } from '../source/types';
import {
  buildRecords,
  filterItems,
  filterSignature,
  foldSearchTerm,
  isFilterActive,
  matchesRecord,
  parseQuery,
} from './filters';

function item(overrides: Partial<WallItem> = {}): WallItem {
  return {
    id: '0123456789abcdef0123456789abcdef01234567',
    w: 800,
    h: 600,
    n: 'Blue_Sky.jpg',
    rt: 'S',
    st: 3,
    fav: false,
    tags: [
      ['long_hair', 'general', 0.9],
      ['original', 'copyright', 0.8],
    ],
    mtime: 1_700_000_000,
    group: 'Travel Photos',
    ...overrides,
  };
}

describe('parseQuery', () => {
  it('folds case, underscores and whitespace', () => {
    expect(foldSearchTerm('  Long_Hair  ')).toBe('long hair');
    expect(parseQuery('  Long_Hair ')).toEqual([
      { value: 'long hair', field: 'any', exclude: false },
    ]);
  });

  it('supports exclusion, quoted values and Chinese field aliases', () => {
    expect(parseQuery('-tag:"two words" 标签:原创')).toEqual([
      { value: 'two words', field: 'tag', exclude: true },
      { value: '原创', field: 'tag', exclude: false },
    ]);
  });

  it('treats unknown prefixes as plain terms and drops empty tokens', () => {
    expect(parseQuery('bad:value - ""')).toEqual([
      { value: 'bad:value', field: 'any', exclude: false },
    ]);
  });
});

describe('matching', () => {
  it('matches rating raw value and localized label', () => {
    const record = buildRecords([item()]).get(item().id)!;
    expect(matchesRecord(record, parseQuery('rating:s'))).toBe(true);
    expect(matchesRecord(record, parseQuery('rating:敏感'))).toBe(true);
    expect(matchesRecord(record, parseQuery('rating:g'))).toBe(false);
  });

  it('applies every term as AND and honors exclusion', () => {
    const record = buildRecords([item()]).get(item().id)!;
    expect(matchesRecord(record, parseQuery('tag:long_hair group:travel'))).toBe(true);
    expect(matchesRecord(record, parseQuery('tag:long_hair -group:travel'))).toBe(false);
  });

  it('filters loaded items with and without a search index', () => {
    const items = [item(), item({ id: 'f'.repeat(40), n: 'plain.png', tags: [], group: undefined })];
    const records = buildRecords(items);
    expect(filterItems(items, { query: 'tag:original' })).toHaveLength(1);
    expect(filterItems(items, { query: 'tag:original' }, records)).toHaveLength(1);
    expect(filterItems(items, { query: '' })).toEqual(items);
  });
});

describe('filter state helpers', () => {
  it('normalizes the filter signature', () => {
    expect(isFilterActive({ query: '  ' })).toBe(false);
    expect(isFilterActive({ query: 'x' })).toBe(true);
    expect(filterSignature({ query: '  Long_Hair ' })).toBe('long_hair');
  });

  it('falls back to item fields when a record is missing', () => {
    const items = [item()];
    const records = new Map<string, SearchRecord>();
    expect(filterItems(items, { query: 'tag:long_hair' }, records)).toHaveLength(1);
  });

  it('supports visual filters ori:, star:, fav:, and min:', () => {
    const land = item({ id: 'a'.repeat(40), w: 2400, h: 1200, st: 4, fav: true });
    const port = item({ id: 'b'.repeat(40), w: 900, h: 1600, st: 2, fav: false });
    const sq = item({ id: 'c'.repeat(40), w: 1000, h: 1000, st: 5, fav: false });
    const all = [land, port, sq];
    expect(filterItems(all, { query: 'ori:land' }).map((x) => x.id)).toEqual([land.id]);
    expect(filterItems(all, { query: 'ori:port' }).map((x) => x.id)).toEqual([port.id]);
    expect(filterItems(all, { query: 'ori:sq' }).map((x) => x.id)).toEqual([sq.id]);
    expect(filterItems(all, { query: 'star:4+' }).map((x) => x.id)).toEqual([land.id, sq.id]);
    expect(filterItems(all, { query: 'fav:1' }).map((x) => x.id)).toEqual([land.id]);
    expect(filterItems(all, { query: 'min:2k' }).map((x) => x.id)).toEqual([land.id]);
  });
});
