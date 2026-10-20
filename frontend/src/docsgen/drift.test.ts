import { renderDocs } from "./render";

/**
 * The committed docs and legal pages are exactly what `make gen-docs` writes from the app's
 * copy today. A change to `en.json`, a guide's `steps.ts`, `ebLabels.ts` or `googleLabels.ts`
 * without a re-run fails here, as it does in CI's contract job.
 */

// The files as committed, keyed by their path from the repository root.
const committed = Object.fromEntries(
  Object.entries({
    ...import.meta.glob<string>(
      [
        "../../../docs/guides/enable-banking.md",
        "../../../docs/guides/google-drive.md",
      ],
      { query: "?raw", import: "default", eager: true },
    ),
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

// The screenshots that exist, by their path under `public/guide/`: the generator leaves out
// (or stands a placeholder in for) the ones not taken yet.
const shots = new Set(
  Object.keys({
    ...import.meta.glob("/public/guide/enable-banking/*.webp"),
    ...import.meta.glob("/public/guide/google-drive/*.webp"),
  }).map((path) => path.replace(/^\/public\/guide\//, "")),
);

test("the generated docs and legal pages are committed as generated (run make gen-docs)", () => {
  const generated = renderDocs((path) => shots.has(path));
  expect(Object.keys(committed).sort()).toEqual(Object.keys(generated).sort());
  for (const [path, text] of Object.entries(generated))
    expect(committed[path], path).toBe(text);
});
