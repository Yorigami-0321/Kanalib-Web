import { describe, expect, it } from 'vitest';
import { isOpaqueName } from './format';

describe('isOpaqueName', () => {
  it('认纯数字与纯 hex', () => {
    expect(isOpaqueName('1234567890')).toBe(true);
    expect(isOpaqueName('ec43126f2bc1a4d5e6f70819a2b3c4d5')).toBe(true);
  });

  it('认带前缀/后缀的哈希', () => {
    expect(isOpaqueName('maomi_2648729d0f1a4c3b8e5d6f7a9b0c1d2e3f4b05cb')).toBe(true);
    expect(isOpaqueName('2648729d0f1a4c3b8e5d6f7a9b0c1d2e3f4b05cb_raw')).toBe(true);
  });

  it('认混入非 hex 字符的长串', () => {
    expect(isOpaqueName('ec43126f2bc1l6a4d5e6f70819a2b3c4d5')).toBe(true);
  });

  it('不误伤语义文件名', () => {
    expect(isOpaqueName('illust_106877856_20230820_141506')).toBe(false);
    expect(isOpaqueName('my summer trip 2024')).toBe(false);
    expect(isOpaqueName('cafe')).toBe(false);
    expect(isOpaqueName('v1.2')).toBe(false);
  });
});
