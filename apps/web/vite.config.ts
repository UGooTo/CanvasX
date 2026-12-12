import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Tauri 期望 devUrl 固定 1420；sidecar 独立跑在 8787（CORS 已放行本地来源）。
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: {
    outDir: 'dist', target: 'es2022', emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          flow: ['@xyflow/react'],
          tauri: ['@tauri-apps/api/core', '@tauri-apps/api/webview'],
          h2i: ['html-to-image'],
        },
      },
    },
  },
  envPrefix: ['VITE_', 'CANVASX_'],
})
