/**
 * Anything clickable that does something looks like a button; only a move to another place
 * looks like a link (`.link`: primary and underlined). Bare primary text that runs an action
 * reads as neither, so the three ways it used to get in are refused here:
 * - the `.link-action` class (primary text, no underline);
 * - a `variant="ghost"` Button (no border, no fill);
 * - a raw `<button>` painted in primary or underlined text with no border and no resting fill.
 */
const modules = import.meta.glob<string>("../**/*.{ts,tsx,css}", {
  query: "?raw",
  import: "default",
  eager: true,
});

const source = Object.entries(modules)
  .filter(([f]) => !/\.test\.tsx?$/.test(f) && !f.endsWith("schema.d.ts"))
  .map(([f, text]) => ({ file: f.replace(/^\.\.\//, ""), text }));

test("nothing uses the .link-action class", () => {
  const hits = source
    .filter(({ text }) => text.includes("link-action"))
    .map(({ file }) => file);
  expect(hits).toEqual([]);
});

test('no Button is variant="ghost"', () => {
  const hits = source
    .filter(({ text }) => /variant=["{]+\s*["']?ghost["']/.test(text))
    .map(({ file }) => file);
  expect(hits).toEqual([]);
});

/** The opening tag starting at `from` (`<button ... >`): the first `>` outside `{...}`, so an
 *  arrow function in `onClick={() => ...}` does not end it. */
function openingTag(text: string, from: number): string {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

/** A raw <button> styled as text: primary or underlined text, and no border or resting
 *  background class (`hover:bg-…` alone is not a resting fill). */
function isTextButton(tag: string): boolean {
  // Variant prefixes stay on their token, so `hover:bg-x` never counts as `bg-x`.
  const tokens = tag.split(/[\s"'`{}(),?$]+/);
  return (
    (tokens.includes("text-primary") || tokens.includes("underline")) &&
    !tokens.some((c) => /^border(?:-|$)/.test(c)) &&
    !tokens.some((c) => c.startsWith("bg-"))
  );
}

test("no raw <button> is styled as primary or underlined text with no border or fill", () => {
  const hits = source.flatMap(({ file, text }) =>
    [...text.matchAll(/<button\b/g)]
      .map((m) => openingTag(text, m.index))
      .filter(isTextButton)
      .map((tag) => `${file}: ${tag.replace(/\s+/g, " ").slice(0, 120)}`),
  );
  expect(hits).toEqual([]);
});

test("the scan tells a text button from a real one", () => {
  expect(
    isTextButton(
      '<button onClick={() => go()} className="px-1 text-primary hover:underline">',
    ),
  ).toBe(true);
  expect(
    isTextButton(
      '<button className="text-primary hover:bg-primary-subtle rounded-md">',
    ),
  ).toBe(true);
  expect(
    isTextButton(
      '<button className="border border-border-strong bg-surface text-primary">',
    ),
  ).toBe(false);
  expect(isTextButton('<button className="bg-primary text-on-primary">')).toBe(
    false,
  );
  expect(isTextButton('<button className="text-text-muted underline">')).toBe(
    true,
  );
  expect(
    isTextButton('<button className="text-text-muted hover:underline">'),
  ).toBe(false);
});
