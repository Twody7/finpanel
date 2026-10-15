import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": "/src" } },
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://localhost:8000", changeOrigin: false } },
    // The app's own folder, plus the published docs, which src/docsgen/drift.test.ts reads to
    // check they match the copy they are generated from. Nothing else outside frontend/.
    fs: { allow: [".", "../docs"] },
  },
  build: { sourcemap: false },
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { url: "http://localhost:3000" } },
    globals: true,
    setupFiles: ["src/test/setup.ts"],
    // Empty for CSS, except the files whose `?raw` text a test inspects: logo.css, and the
    // legal pages' generated stylesheet (src/docsgen/drift.test.ts).
    css: { include: [/logo\.css/, /public\/legal\/legal\.css/] },
    // Playwright owns frontend/e2e/*.spec.ts; keep vitest from also collecting those files.
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
