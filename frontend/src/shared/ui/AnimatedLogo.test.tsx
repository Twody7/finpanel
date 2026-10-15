import { render, screen } from "@testing-library/react";
import light from "@/assets/brand/finpanel-logo-horizontal.svg?raw";
import dark from "@/assets/brand/finpanel-logo-horizontal-dark.svg?raw";
import css from "@/styles/logo.css?raw";
import { AnimatedLogo } from "./AnimatedLogo";

// Parsed as HTML, like the inlined markup the browser actually sees.
const parse = (raw: string) =>
  new DOMParser().parseFromString(raw, "text/html").documentElement;

function copies(container: HTMLElement) {
  return Array.from(container.querySelectorAll("svg"));
}

test("is named finpanel exactly once", () => {
  render(<AnimatedLogo className="h-20" />);
  expect(screen.getAllByRole("img", { name: "finpanel" })).toHaveLength(1);
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveClass("h-20");
});

test("renders both theme variants toggled by dark: classes", () => {
  const { container } = render(<AnimatedLogo />);
  const [l, d] = copies(container);
  expect(copies(container)).toHaveLength(2);
  expect(l?.parentElement).toHaveClass("dark:hidden");
  expect(d?.parentElement).toHaveClass("hidden", "dark:block");
});

test("each copy has its own gradient ids and every url(#) resolves in-copy", () => {
  const { container } = render(<AnimatedLogo />);
  const seen = new Set<string>();
  for (const svg of copies(container)) {
    const ids = Array.from(svg.querySelectorAll("linearGradient")).map(
      (g) => g.id,
    );
    expect(ids).toHaveLength(4);
    for (const id of ids) {
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    const refs = [...svg.innerHTML.matchAll(/url\(#([^)]+)\)/g)].map(
      (m) => m[1],
    );
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(ids).toContain(r);
  }
});

test("injected markup has no inline style and keeps the artwork colours", () => {
  const { container } = render(<AnimatedLogo />);
  expect(container.innerHTML).not.toMatch(/style=/);
  expect(container.innerHTML).not.toMatch(/sodipodi:namedview/);
  const wordmark = container.querySelector("svg g[aria-label=finpanel]");
  expect(wordmark).toHaveAttribute("font-weight", "900");
  expect(wordmark).toHaveAttribute("font-size", "300px");
  expect(wordmark).toHaveAttribute("letter-spacing", "-16");
  expect(wordmark?.getAttribute("font-family")).toBe(
    "'Inter Display', Inter, Arial, sans-serif",
  );
  const fills = Array.from(wordmark!.querySelectorAll("path")).map((p) =>
    p.getAttribute("fill"),
  );
  expect(fills).toEqual(["#0e233c", "#085df3"]);
});

test("the animation targets match the real artwork structure", () => {
  for (const raw of [light, dark]) {
    const svg = parse(raw);
    expect(svg.querySelectorAll("svg > g:first-of-type > path")).toHaveLength(
      1,
    );
    for (const n of [1, 2, 3])
      expect(
        svg.querySelectorAll(`svg > g:first-of-type > rect:nth-of-type(${n})`),
      ).toHaveLength(1);
    expect(svg.querySelectorAll("svg > g[aria-label=finpanel]")).toHaveLength(
      1,
    );
  }
});

test("every animation declaration sits inside the no-preference media block", () => {
  const m = css.match(/@media \(prefers-reduced-motion: no-preference\)\s*\{/);
  expect(m).not.toBeNull();
  const start = m!.index! + m![0].length;
  let depth = 1;
  let end = start;
  while (depth > 0 && end < css.length) {
    if (css[end] === "{") depth++;
    if (css[end] === "}") depth--;
    end++;
  }
  const outside = css.slice(0, m!.index) + css.slice(end);
  expect(outside).not.toMatch(/animation/);
  expect(css.slice(start, end)).toMatch(/animation/);
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,6}\b|rgb\(/);
});

test("is framed to centre the artwork: viewBox 18.7 36.4 1702.1 544.8, no width/height", () => {
  const { container } = render(<AnimatedLogo />);
  for (const svg of copies(container)) {
    expect(svg.getAttribute("viewBox")).toBe("18.7 36.4 1702.1 544.8");
    expect(svg).not.toHaveAttribute("width");
    expect(svg).not.toHaveAttribute("height");
  }
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveClass(
    "aspect-[1702.1/544.8]",
  );
});

test("only the chosen build-in remains, and the svg may overflow while it animates", () => {
  expect(css).not.toContain("data-variant");
  expect(css).toContain("logo-roof");
  expect(css).toContain("clip-path");
  render(<AnimatedLogo />);
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveClass(
    "[&_svg]:overflow-visible",
  );
  expect(screen.getByRole("img", { name: "finpanel" })).not.toHaveAttribute(
    "data-variant",
  );
});

test("loop adds animated-logo--loop; the default plays once", () => {
  const { rerender } = render(<AnimatedLogo />);
  expect(screen.getByRole("img", { name: "finpanel" })).not.toHaveClass(
    "animated-logo--loop",
  );
  rerender(<AnimatedLogo loop />);
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveClass(
    "animated-logo--loop",
  );
});

/** The body of the no-preference media block. */
function motionBlock() {
  const m = css.match(/@media \(prefers-reduced-motion: no-preference\)\s*\{/)!;
  const start = m.index! + m[0].length;
  let depth = 1;
  let end = start;
  while (depth > 0 && end < css.length) {
    if (css[end] === "{") depth++;
    if (css[end] === "}") depth--;
    end++;
  }
  return css.slice(start, end);
}

test("the loop is three builds on a 9s period (two fades), not infinite, all inside the no-preference block", () => {
  const block = motionBlock();
  for (const name of ["logo-bar-loop", "logo-roof-loop", "logo-wordmark-loop"])
    expect(block).toContain(`@keyframes ${name}`);
  // 2 full cycles plus the 700ms build of the third (7.78% of 9s): ends on the finished logo.
  const loops = block.match(/animation:[^;]*9s[^;]*;/g) ?? [];
  expect(loops).toHaveLength(3);
  for (const l of loops) {
    expect(l).toContain("2.0778");
    expect(l).not.toContain("infinite");
  }
  expect(css).not.toContain("infinite");
  // Nothing mentioning the loop sits outside the media block.
  expect(
    css.replace(block, "").match(/animated-logo--loop|logo-\w+-loop/g),
  ).toBeNull();
});

test("the loop's 2.0778 iterations are two 9s periods plus the build, which ends at a 7.78% stop in every part", () => {
  // Change the period, the build or the count alone and the run no longer ends on the
  // finished logo (the base state): this ties the three numbers together.
  const block = motionBlock();
  for (const name of [
    "logo-bar-loop",
    "logo-roof-loop",
    "logo-wordmark-loop",
  ]) {
    const rule = new RegExp(
      `animation:\\s*${name}\\s+(\\d+(?:\\.\\d+)?)s[^;]*?\\s(\\d+\\.\\d+)\\s+backwards`,
    ).exec(block);
    expect(rule, name).not.toBeNull();
    const period = Number(rule![1]) * 1000;
    const iterations = Number(rule![2]);
    const frames = new RegExp(
      `@keyframes ${name} \\{([\\s\\S]*?)\\n  \\}`,
    ).exec(block)![1]!;
    const stops = [...frames.matchAll(/(\d+(?:\.\d+)?)% \{/g)].map((m) =>
      Number(m[1]),
    );
    expect(period).toBe(9000);
    // The build is the one-shot animation's 700ms: every part has a stop where it ends.
    const built = Math.round((700 / period) * 10000) / 100;
    expect(stops).toContain(built);
    expect(iterations).toBeCloseTo(2 + built / 100, 4);
  }
});
