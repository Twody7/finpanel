import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": "/src" } },
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://localhost:8000", changeOrigin: false } },
  },
  build: { sourcemap: false },
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "http://localhost:3000" } },
    globals: true,
    setupFiles: ["src/test/setup.ts"],
    // Empty for CSS, except logo.css whose `?raw` text a test inspects.
    css: { include: [/logo\.css/] },
    // Playwright owns frontend/e2e/*.spec.ts; keep vitest from also collecting those files.
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
