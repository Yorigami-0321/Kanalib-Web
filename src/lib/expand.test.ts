import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  beginExpand,
  cancelExpand,
  containRect,
  expandRevealDelay,
  expanding,
} from './expand';

afterEach(() => {
  vi.useRealTimers();
});

describe('containRect', () => {
  it('letterboxes a wide image into a tall viewport', () => {
    expect(containRect(200, 100, 100, 100)).toEqual({ x: 0, y: 25, w: 100, h: 50 });
  });

  it('offsets the content area when a sidebar is open', () => {
    expect(containRect(100, 200, 200, 200, 40, 10)).toEqual({
      x: 90,
      y: 10,
      w: 100,
      h: 200,
    });
  });

  it('falls back to the viewport for unknown dimensions', () => {
    expect(containRect(0, 100, 300, 200, 5, 6)).toEqual({ x: 5, y: 6, w: 300, h: 200 });
  });

});

describe('expand window', () => {
  // 中文测试：取消展开
  it('cancelExpand closes the window and is safe without a live clone', () => {
    beginExpand();
    expect(expanding()).toBe(true);
    cancelExpand();
    expect(expanding()).toBe(false);
    expect(expandRevealDelay()).toBe(0);
  });

  it('opens a short reveal window and reports a bounded delay', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    expect(expanding()).toBe(false);
    beginExpand();
    expect(expanding()).toBe(true);
    const delay = expandRevealDelay();
    expect(delay).toBeGreaterThanOrEqual(0);
    expect(delay).toBeLessThanOrEqual(380);

    vi.advanceTimersByTime(600);
    expect(expanding()).toBe(false);
    expect(expandRevealDelay()).toBe(0);
  });
});
