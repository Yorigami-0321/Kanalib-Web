import { defineConfig } from 'vitest/config';

export default defineConfig({
  // 契约 fixture 在仓库根，测试需要跨出 web/ 读取。
  server: { fs: { allow: ['..'] } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
