import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// 개발 서버에서만 쓰는 API 프록시. 대상 주소는 .env / 환경변수(VITE_API_PROXY_TARGET)로 주입한다.
// 기본값은 로컬 개발용 loopback 이며, LAN 서버 주소를 소스에 하드코딩하지 않는다.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.VITE_API_PROXY_TARGET || 'http://localhost:8787';
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': { target, changeOrigin: false },
      },
    },
    build: { outDir: 'dist', emptyOutDir: true },
  };
});
