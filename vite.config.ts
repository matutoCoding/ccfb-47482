import { defineConfig } from 'vite';

// 纯前端静态应用：无后端，地形/航迹数据放 public/data 由 fetch 加载，
// 用户数据（航线、日志）存 IndexedDB。
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    chunkSizeWarningLimit: 1500,
  },
  server: {
    port: 5173,
    open: true,
  },
});
