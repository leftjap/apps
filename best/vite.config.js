import { defineConfig } from 'vite'

export default defineConfig({
  base: process.env.GH_PAGES ? '/apps/best/' : '/',
  server: { port: 5179, strictPort: true },
  // bare `vitest` 가 watch 모드로 멈추지 않게 한다.
  test: { watch: false },
})
