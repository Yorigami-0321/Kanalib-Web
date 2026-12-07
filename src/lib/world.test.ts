import { describe, expect, it } from 'vitest';
import { layoutCell, rebaseCamera, type CellSpec } from './world';
import type { WallItem } from '../source/types';

function item(id: string, w: number, h: number): WallItem {
  return { id, n: id, w, h, rt: 'G', st: 0, fav: false, tags: [], mtime: 0 };
}

function spec(count: number, gap = 4): CellSpec {
  const items = Array.from({ length: count }, (_, i) => item(`i${i}`, 1600, 1000 + i * 37));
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
          if (covered < inner * 0.9) thin.push(`count=${count} b=${b} c=${c} covered=${Math.round(covered)}`);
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
});

describe('rebaseCamera', () => {
  const cellWidth = 1200;
  const cellHeight = 800;

  it('量级不足时不重定基', () => {
    expect(rebaseCamera({ x: 1000, y: -2000 }, { x: 0, y: 0 }, cellWidth, cellHeight, 1, 1e7)).toBeNull();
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
    // 绝对视口原点不变：可见格子集合不变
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
    expect((5000 - next!.origin.x) * zoom - next!.camera.x).toBeCloseTo((5000 - origin.x) * zoom - camera.x, 6);
  });
});
