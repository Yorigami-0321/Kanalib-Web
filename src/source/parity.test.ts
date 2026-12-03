import { afterEach, describe, expect, it, vi } from 'vitest';

import golden from '../../../fixtures/contract/item.golden.json';
import { ApiSource } from './ApiSource';
import { StaticSource } from './StaticSource';

const SECOND_ID = 'fedcba9876543210fedcba9876543210fedcba98';

const items = [
  { ...golden.shared, ...golden.api_extra },
  {
    ...golden.shared,
    ...golden.api_extra,
    id: SECOND_ID,
    n: 'contract-photo-2.jpg',
    g: 'contract-group-2',
  },
];

const staticIndex = {
  schema: 1,
  count: items.length,
  shard_size: 60,
  shards: [{ i: 0, path: 'm/000.json', count: items.length }],
  facets: {
    tags: [{ name: 'long hair', category: 'general', count: items.length }],
    groups: [golden.shared.g, 'contract-group-2'],
  },
  paths: { t256: 't256/', t512: 't512/', t1024: 't1024/', t2048: 't2048/' },
};

const apiIndex = {
  schema: 1,
  count: items.length,
  facets: staticIndex.facets,
  paths: staticIndex.paths,
  capabilities: {
    source: 'api',
    server_search: true,
    server_filter: true,
    can_write: false,
    has_works: true,
    has_authors: true,
    has_collections: true,
    media_tiers: ['t256', 't512', 't1024', 't2048'],
    original_proxy: false,
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AR-05 static/api parity', () => {
  it('returns the same items in the same order from both sources', async () => {
    const responses = new Map<string, unknown>([
      ['/data/index.json', staticIndex],
      ['/data/m/000.json', { items }],
      ['/api/index', apiIndex],
      ['/api/items', { items, next: null }],
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost/').pathname;
        const payload = responses.get(path);
        if (payload === undefined) {
          return new Response('not found', { status: 404 });
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const staticSource = new StaticSource('./data/');
    expect((await staticSource.init()).count).toBe(items.length);
    await staticSource.loadMore();

    const apiSource = new ApiSource('/api/');
    expect((await apiSource.init()).count).toBe(items.length);
    await apiSource.loadMore();

    expect(staticSource.items().map((item) => item.id)).toEqual([
      golden.shared.id,
      SECOND_ID,
    ]);
    expect(apiSource.items()).toEqual(staticSource.items());
  });
});
