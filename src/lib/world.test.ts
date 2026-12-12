import { describe, expect, it } from 'vitest';
import {
  cellTilesInView,
  layoutCell,
  layoutFeaturedWorld,
  measureWorld,
  rebaseCamera,
  type CellSpec,
  type PlacedTile,
} from './world';
import type { WallItem } from '../source/types';

function item(id: string, w: number, h: number): WallItem {
  return { id, n: id, w, h, rt: 'G', st: 0, fav: false, tags: [], mtime: 0 };
}

function spec(count: number, gap = 4): CellSpec {
  const items = Array.from({ length: count }, (_, i) => item('i' + i, 1600, 1000 + i * 37));
  return { items, seed: 7, cellWidth: 1200, cellHeight: 800, gap };
}

describe('layoutCell 池子取尽不留空白带', () => {
  const inner = (1200 - 4) * (800 - 4);

  it('池子小于单格需求时每个格子仍然铺满', () => {
    const thin: string[] = [];
    for (const count of [1, 2, 3, 5, 8]) {
      for (let b = -2; b <= 2; b += 1) {
        for (let c = -2; c <= 2; c += 1) {
          const tiles = layoutCell(spec(count), b, c);
          const covered = tiles.reduce((sum, tile) => sum + tile.rect.w * tile.rect.h, 0);
          if (covered < inner * 0.9) {
            thin.push('count=' + count + ' b=' + b + ' c=' + c + ' covered=' + Math.round(covered));
          }
        }
      }
    }
    expect(thin).toEqual([]);
  });

  it('池子充足时格内不重复', () => {
    const tiles = layoutCell(spec(400), 1, 1);
    const ids = new Set(tiles.map((tile) => tile.index));
    expect(ids.size).toBe(tiles.length);
  });

  it('池子充足时任意种子/格位都不产生重复 index', () => {
    const items = Array.from({ length: 40 }, (_, i) =>
      item('d' + i, 1600, 900 + (i % 7) * 120),
    );
    const duplicates: string[] = [];
    for (let seed = 0; seed < 24; seed += 1) {
      for (let b = -1; b <= 1; b += 1) {
        for (let c = -1; c <= 1; c += 1) {
          const tiles = layoutCell(
            { items, seed, cellWidth: 1200, cellHeight: 800, gap: 4 },
            b,
            c,
          );
          const seen = new Set<number>();
          for (const tile of tiles) {
            if (seen.has(tile.index)) {
              duplicates.push('seed=' + seed + ' b=' + b + ' c=' + c + ' idx=' + tile.index);
            }
            seen.add(tile.index);
          }
        }
      }
    }
    expect(duplicates).toEqual([]);
  });
});

describe('cellTilesInView 边界', () => {
  const view = { x: 0, y: 0, w: 800, h: 600 };

  it('格子尺寸为 0/负/非有限值时直接返回空数组', () => {
    expect(cellTilesInView({ ...spec(10), cellWidth: 0 }, view)).toEqual([]);
    expect(cellTilesInView({ ...spec(10), cellHeight: -1 }, view)).toEqual([]);
    expect(cellTilesInView({ ...spec(10), cellWidth: Infinity }, view)).toEqual([]);
    expect(cellTilesInView({ ...spec(10), cellHeight: NaN }, view)).toEqual([]);
  });

  it('view 非有限值时直接返回空数组', () => {
    expect(cellTilesInView(spec(10), { x: Infinity, y: 0, w: 800, h: 600 })).toEqual([]);
    expect(cellTilesInView(spec(10), { x: 0, y: 0, w: NaN, h: 600 })).toEqual([]);
  });

  it('巨大有限值导致格号超出安全整数时直接返回空数组', () => {
    expect(cellTilesInView(spec(10), { x: 1e300, y: 1e300, w: 800, h: 600 })).toEqual([]);
  });

  it('超大 view 每轴最多展开 64 格，不会无限循环', () => {
    const tiles = cellTilesInView(spec(4), { x: 0, y: 0, w: 1e9, h: 1e9 }, 0);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThan(64 * 64 * 16);
  });

  it('cache 键包含 spec 参数，换 seed 后不会命中旧布局', () => {
    const cache = new Map<string, PlacedTile[]>();
    const fresh = cellTilesInView(spec(20), view, 0);
    expect(cellTilesInView(spec(20), view, 0, cache).map((tile) => tile.index)).toEqual(
      fresh.map((tile) => tile.index),
    );
    const reseeded = { ...spec(20), seed: 99 };
    const freshReseeded = cellTilesInView(reseeded, view, 0);
    expect(cellTilesInView(reseeded, view, 0, cache).map((tile) => tile.index)).toEqual(
      freshReseeded.map((tile) => tile.index),
    );
    expect(cache.size).toBeLessThanOrEqual(64);
  });
});

describe('measureWorld 边界', () => {
  const items = [item('a', 1600, 1000), item('b', 1000, 1600), item('c', 1200, 1200)];

  it('非法宽度/目标行高返回空几何', () => {
    expect(measureWorld(items, { width: 0, gap: 4, targetHeight: 200 })).toEqual({
      rows: [],
      height: 0,
    });
    expect(measureWorld(items, { width: NaN, gap: 4, targetHeight: 200 })).toEqual({
      rows: [],
      height: 0,
    });
    expect(measureWorld(items, { width: 800, gap: 4, targetHeight: 0 })).toEqual({
      rows: [],
      height: 0,
    });
    expect(measureWorld(items, { width: 800, gap: 4, targetHeight: NaN })).toEqual({
      rows: [],
      height: 0,
    });
  });

  it('gap 大于等于宽度时行高仍为正数', () => {
    const geometry = measureWorld(items, { width: 100, gap: 200, targetHeight: 120 });
    expect(geometry.rows.length).toBeGreaterThan(0);
    expect(geometry.rows.every((row) => row.height > 0 && Number.isFinite(row.height))).toBe(
      true,
    );
    expect(geometry.height).toBeGreaterThan(0);
  });

  it('includePartialRow=false 且没有满行时保留第一条未满行', () => {
    const geometry = measureWorld(items, {
      width: 4000,
      gap: 4,
      targetHeight: 200,
      includePartialRow: false,
    });
    expect(geometry.rows).toHaveLength(1);
    expect(geometry.rows[0]).toMatchObject({ start: 0, end: items.length, stretch: false });
    expect(geometry.height).toBeGreaterThan(0);
  });
});

describe('rebaseCamera', () => {
  const cellWidth = 1200;
  const cellHeight = 800;

  it('量级不足时不重定基', () => {
    expect(
      rebaseCamera({ x: 1000, y: -2000 }, { x: 0, y: 0 }, cellWidth, cellHeight, 1, 1e7),
    ).toBeNull();
  });

  it('zoom=0/非有限参数返回 null，避免除零与 NaN 坐标', () => {
    expect(
      rebaseCamera({ x: 1e8, y: 0 }, { x: 0, y: 0 }, cellWidth, cellHeight, 0, 1e7),
    ).toBeNull();
    expect(
      rebaseCamera({ x: 1e8, y: 0 }, { x: 0, y: 0 }, cellWidth, cellHeight, NaN, 1e7),
    ).toBeNull();
    expect(
      rebaseCamera({ x: Infinity, y: 0 }, { x: 0, y: 0 }, cellWidth, cellHeight, 1, 1e7),
    ).toBeNull();
    expect(rebaseCamera({ x: 1e8, y: 0 }, { x: 0, y: 0 }, 0, cellHeight, 1, 1e7)).toBeNull();
  });

  it('重定基后同一绝对世界点的屏幕坐标不变，相机量级收敛', () => {
    const zoom = 1.25;
    const camera = { x: 2.4e7, y: -1.8e7 };
    const origin = { x: 0, y: 0 };
    const next = rebaseCamera(camera, origin, cellWidth, cellHeight, zoom, 1e7);
    expect(next).not.toBeNull();
    const worldX = 123456;
    const worldY = -654321;
    const screenBeforeX = (worldX - origin.x) * zoom - camera.x;
    const screenBeforeY = (worldY - origin.y) * zoom - camera.y;
    const screenAfterX = (worldX - next!.origin.x) * zoom - next!.camera.x;
    const screenAfterY = (worldY - next!.origin.y) * zoom - next!.camera.y;
    expect(screenAfterX).toBeCloseTo(screenBeforeX, 6);
    expect(screenAfterY).toBeCloseTo(screenBeforeY, 6);
    expect(Math.abs(next!.camera.x)).toBeLessThan(Math.abs(camera.x));
    expect(Math.abs(next!.camera.y)).toBeLessThan(Math.abs(camera.y));
    expect(next!.camera.x / zoom + next!.origin.x).toBeCloseTo(camera.x / zoom + origin.x, 6);
    expect(next!.camera.y / zoom + next!.origin.y).toBeCloseTo(camera.y / zoom + origin.y, 6);
  });

  it('origin 已有偏移时继续累加且画面不动', () => {
    const zoom = 1;
    const camera = { x: 1.5e7, y: 0 };
    const origin = { x: 1200 * 5, y: 0 };
    const next = rebaseCamera(camera, origin, cellWidth, cellHeight, zoom, 1e7);
    expect(next).not.toBeNull();
    expect(next!.origin.x).toBe(origin.x + Math.round(camera.x / cellWidth) * cellWidth);
    expect((5000 - next!.origin.x) * zoom - next!.camera.x).toBeCloseTo(
      (5000 - origin.x) * zoom - camera.x,
      6,
    );
  });
});

describe('layoutFeaturedWorld 无锚点', () => {
  it('heroX 夹在世界内且不破坏图片比例/rightW', () => {
    const items = [
      item('hero', 2000, 1000),
      item('a', 1600, 1200),
      item('b', 1200, 1600),
      item('c', 1000, 1000),
      item('d', 1600, 900),
      item('e', 1400, 1000),
      item('f', 1200, 800),
      item('g', 1000, 1400),
    ];
    const width = 1000;
    const out = layoutFeaturedWorld(
      items,
      { width, gap: 6, targetHeight: 220 },
      'hero',
      { centerX: width * 3, viewHeight: 800, bottomInset: 0 },
    );
    const hero = out.tiles.find((tile) => tile.item.id === 'hero');
    expect(hero).toBeDefined();
    expect(hero!.rect.x).toBeGreaterThanOrEqual(0);
    expect(hero!.rect.x + hero!.rect.w).toBeLessThanOrEqual(width + 1e-6);
    expect(hero!.rect.w / hero!.rect.h).toBeCloseTo(2, 6);
    expect(
      out.tiles
        .filter((tile) => tile.item.id !== 'hero')
        .every((tile) => tile.rect.x >= 0 && tile.rect.x + tile.rect.w <= width + 1e-6),
    ).toBe(true);
  });
});
