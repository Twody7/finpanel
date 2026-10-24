/**
 * Anything clickable that does something looks like a button; only a move to another place
 * looks like a link (`.link`: primary and underlined). Bare primary text that runs an action
 * reads as neither, so the three ways it used to get in are refused here:
 * - the `.link-action` class (primary text, no underline);
 * - a `variant="ghost"` Button (no border, no fill);
 * - a raw `<button>` with the `.link` class, or painted in primary or underlined text, with no
 *   border and no resting fill.
 *
 * One exception: a toggletip on a figure (`InfoTip` with children, the "▲ 2.1%" of a change)
 * is a dotted underline, the established "there's more here" cue for a term. It reveals a
 * sentence and does nothing, so it is not an action that must look like a button.
 *
 * Known limit: the scan reads class names written out in the tag. A class held in a constant
 * (`className={LINK}`) or built elsewhere cannot be followed statically, so a raw button styled
 * that way is not caught; review keeps those out.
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

/** The opening tag starting at `from` (`<button ... >`): the first `>` outside a quoted
 *  string and outside `{...}`, so neither the arrow of `onClick={() => ...}` nor a class such
 *  as `[&>svg]:h-4` (in `"..."` or in a `{`...`}` template) ends it early. */
function openingTag(text: string, from: number): string {
  // What the scanner is inside: an expression (`{`), a string (`"` or `'`) or a template.
  const stack: string[] = [];
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    const top = stack.at(-1);
    if (top === '"' || top === "'") {
      if (c === "\\" && stack.length > 1) i++;
      else if (c === top) stack.pop();
    } else if (top === "`") {
      if (c === "\\") i++;
      else if (c === "`") stack.pop();
      else if (c === "$" && text[i + 1] === "{") {
        stack.push("{");
        i++;
      }
    } else if (c === '"' || c === "'" || c === "`") stack.push(c);
    else if (c === "{") stack.push("{");
    else if (c === "}") stack.pop();
    else if (c === ">" && stack.length === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

/** A raw <button> styled as text: the `.link` class, or primary (any opacity) or underlined
 *  text, with no border and no resting background class (`hover:bg-…` alone is not a fill).
 *  A dotted underline that describes itself (a toggletip on a figure, `aria-describedby`)
 *  is not an action; a dotted underline alone is no pass. */
function isTextButton(tag: string): boolean {
  // Variant prefixes stay on their token, so `hover:bg-x` never counts as `bg-x`.
  const tokens = tag.split(/[\s"'`{}(),?$]+/);
  if (
    tokens.includes("decoration-dotted") &&
    tokens.includes("aria-describedby=")
  )
    return false;
  const looksLikeText = tokens.some(
    (c) =>
      c === "link" || c === "underline" || /^text-primary(?:\/\d+)?$/.test(c),
  );
  return (
    looksLikeText &&
    !tokens.some((c) => /^border(?:-|$)/.test(c)) &&
    !tokens.some((c) => c.startsWith("bg-"))
  );
}

/** The raw <button> opening tags in a source text that are styled as text. */
const textButtons = (text: string) =>
  [...text.matchAll(/<button\b/g)]
    .map((m) => openingTag(text, m.index))
    .filter(isTextButton);

test("no raw <button> is styled as a link or as primary or underlined text with no border or fill", () => {
  const hits = source.flatMap(({ file, text }) =>
    textButtons(text).map(
      (tag) => `${file}: ${tag.replace(/\s+/g, " ").slice(0, 120)}`,
    ),
  );
  expect(hits).toEqual([]);
});

test("the scan tells a text button from a real one", () => {
  const caught = (src: string) => textButtons(src).length > 0;
  // Text buttons.
  expect(
    caught(
      '<button onClick={() => go()} className="px-1 text-primary hover:underline">Go</button>',
    ),
  ).toBe(true);
  expect(
    caught(
      '<button className="text-primary hover:bg-primary-subtle rounded-md">Go</button>',
    ),
  ).toBe(true);
  expect(caught('<button className="link">Go</button>')).toBe(true);
  expect(caught('<button className="text-primary/80">Go</button>')).toBe(true);
  expect(
    caught('<button className="text-text-muted underline">Go</button>'),
  ).toBe(true);
  // A `>` inside the class, quoted or in a template, does not end the tag before the colour.
  expect(
    caught('<button className="[&>svg]:h-4 text-primary">Go</button>'),
  ).toBe(true);
  expect(
    caught(
      '<button className={`[&>svg]:h-4 ${on ? "text-primary" : ""}`} onClick={() => go()}>Go</button>',
    ),
  ).toBe(true);
  // Real buttons, and look-alike classes that are not text styling.
  expect(
    caught(
      '<button className="border border-border-strong bg-surface text-primary">Go</button>',
    ),
  ).toBe(false);
  expect(
    caught('<button className="bg-primary text-on-primary">Go</button>'),
  ).toBe(false);
  expect(
    caught('<button className="text-text-muted hover:underline">Go</button>'),
  ).toBe(false);
  expect(caught('<button className="[&>svg]:h-4 text-text">Go</button>')).toBe(
    false,
  );
  expect(
    caught(
      '<button className="text-text"><span className="text-primary">Go</span></button>',
    ),
  ).toBe(false);
  // A toggletip on a figure: a dotted underline reveals a sentence, it runs nothing.
  expect(
    caught(
      '<button aria-describedby={id} className="underline decoration-dotted">2.1%</button>',
    ),
  ).toBe(false);
  // A dotted underline alone is no pass: an action styled so is still text (review M1).
  expect(
    caught(
      '<button onClick={() => go()} className="text-primary underline decoration-dotted">Go</button>',
    ),
  ).toBe(true);
});
