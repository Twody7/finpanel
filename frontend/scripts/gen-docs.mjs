// `make gen-docs` (pnpm --dir frontend gen:docs): writes the docs and legal pages that repeat
// the app's own copy. The rendering lives in src/docsgen/render.ts, which tsc, eslint and
// vitest already cover; this only loads it through Vite (no extra TypeScript runner) and
// writes each file it returns. Commit what it changes: CI's contract job and
// src/docsgen/drift.test.ts fail while a generated file is stale.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runnerImport } from "vite";

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(frontend, "..");
const guides = join(frontend, "public/guide");

const { module } = await runnerImport(join(frontend, "src/docsgen/render.ts"), {
  root: frontend,
  logLevel: "warn",
});

// Each screenshot by its path under public/guide/ (`google-drive/gd-01-new-project.webp`).
const files = module.renderDocs((path) => existsSync(join(guides, path)));
for (const [path, text] of Object.entries(files)) {
  const target = join(repo, path);
  const before = existsSync(target) ? readFileSync(target, "utf8") : null;
  if (before === text) continue;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  console.log(`${before === null ? "created" : "updated"} ${path}`);
}
