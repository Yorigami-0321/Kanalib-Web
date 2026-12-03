import { describe, expect, it } from 'vitest';

import golden from '../../../fixtures/contract/item.golden.json';
import { filterItems } from '../state/filters';
import { normalizeItem, normalizeSearchIndex } from './StaticSource';

describe('AR-04 golden contract', () => {
  it('normalizeItem keeps every shared field and maps g to group', () => {
    const { g, ...rest } = golden.shared;
    expect(normalizeItem(golden.shared)).toEqual({ ...rest, group: g });
  });

  it('search index built from the same fixture agrees with filters', () => {
    const shared = golden.shared;
    const index = normalizeSearchIndex(
      {
        tags: [shared.tags[0][0], shared.tags[1][0]],
        groups: [shared.g],
        items: [[shared.id, shared.n, [0, 1], 0, shared.st, shared.rt]],
      },
      [1],
    );
    expect(index).not.toBeNull();
    const records = index!.records;
    expect(records.get(shared.id)).toMatchObject({
      id: shared.id,
      name: 'contract-photo.jpg',
      tags: ['long hair', 'original'],
      group: 'contract-group',
      rating: 's',
      shard: 0,
    });

    const item = normalizeItem(shared)!;
    expect(filterItems([item], { query: 'tag:long_hair' }, records)).toHaveLength(1);
    expect(filterItems([item], { query: 'tag:long_hair -original' }, records)).toHaveLength(0);
  });
});
