import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

// 배포본의 화면은 어떤 외부 주소에도 접속할 수 없다.
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', injectTo: 'head-prepend', attrs: { 'http-equiv': 'Content-Security-Policy', content: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'" } }]
}

export default defineConfig({
  main: { build: { rollupOptions: { input: { index: 'src/main/index.ts', worker: 'src/main/worker.ts' } } } },
  preload: { build: { rollupOptions: { input: 'src/preload/index.ts', output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: { root: 'src/renderer', build: { rollupOptions: { input: 'src/renderer/index.html' } }, plugins: [react(), csp] }
})
