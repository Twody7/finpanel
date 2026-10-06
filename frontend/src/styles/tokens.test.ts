/**
 * Brand Kit v2's colours live in src/styles/tokens.css and reach components only through the
 * Tailwind theme. Tailwind silently ignores a class it does not know, so a leftover legacy
 * token (`bg-surface-muted`, `text-negative`) or a raw colour renders as nothing at all, with
 * no error anywhere. This scan is the only thing that notices.
 */
const modules = import.meta.glob<string>("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
});

const source = Object.entries(modules)
  .filter(([f]) => !f.endsWith("schema.d.ts") && !f.endsWith("tokens.test.ts"))
  .map(([f, text]) => ({ file: f.replace(/^\.\.\//, ""), text }));

const LEGACY = [
  /\bsurface-muted\b/,
  /\b(?:bg|text|border|ring|fill|stroke|outline|divide|from|to)-(?:on-)?(?:accent|positive|negative)\b/,
  /\b(?:bg|border|ring|divide)-text-muted\/\d+/,
  /\b(?:bg|text|border|ring)-(?:white|black)\b/,
  /\b(?:bg|text|border|ring|fill|stroke)-(?:zinc|gray|slate|neutral|stone|red|green|blue|amber|yellow|emerald|sky|indigo)-\d{2,3}\b/,
];

const components = source.filter(({ file }) => !/\.test\.tsx?$/.test(file));

test("no component uses a legacy colour token or a Tailwind palette colour", () => {
  // Tests are left out: some assert a legacy class is absent, which is the point.
  const hits = components.flatMap(({ file, text }) =>
    LEGACY.filter((re) => re.test(text)).map((re) => `${file}: ${re}`),
  );
  expect(hits).toEqual([]);
});

test("no component hard-codes a hex colour", () => {
  // Tests may quote a hex in a comment about contrast; components never carry one.
  const hits = components.flatMap(({ file, text }) =>
    [...text.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])/g)].map(
      (m) => `${file}: ${m[0]}`,
    ),
  );
  expect(hits).toEqual([]);
});

test("no component builds a variant class by interpolation", () => {
  // Tailwind finds classes by scanning source text, so `${WIDE}:grid-cols-2` is never
  // generated and the variant silently does nothing. Write each class out in full.
  const hits = components.flatMap(({ file, text }) =>
    [...text.matchAll(/\$\{[\w.]+\}:(?:\[|!?-?[a-z]+-)/g)].map(
      (m) => `${file}: ${m[0]}`,
    ),
  );
  expect(hits).toEqual([]);
});
