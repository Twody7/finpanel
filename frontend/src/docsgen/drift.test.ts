import { renderDocs } from "./render";

/**
 * The committed docs and legal pages are exactly what `make gen-docs` writes from the app's
 * copy today. A change to `en.json`, `steps.ts` or `ebLabels.ts` without a re-run fails here,
 * as it does in CI's contract job.
 */

// The files as committed, keyed by their path from the repository root.
const committed = Object.fromEntries(
  Object.entries({
    ...import.meta.glob<string>("../../../docs/guides/enable-banking.md", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
    ...import.meta.glob<string>("../../../docs/legal/*.md", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
    ...import.meta.glob<string>("../../public/legal/*", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  }).map(([path, text]) => [
    path.replace(/^(\.\.\/)+/, "").replace(/^public\//, "frontend/public/"),
    text,
  ]),
);

// The screenshots that exist: the generator leaves out the ones not taken yet.
const shots = new Set(
  Object.keys(import.meta.glob("/public/guide/enable-banking/*.webp")).map(
    (path) => path.split("/").at(-1)!,
  ),
);

test("the generated docs and legal pages are committed as generated (run make gen-docs)", () => {
  const generated = renderDocs((file) => shots.has(file));
  expect(Object.keys(committed).sort()).toEqual(Object.keys(generated).sort());
  for (const [path, text] of Object.entries(generated))
    expect(committed[path], path).toBe(text);
});
