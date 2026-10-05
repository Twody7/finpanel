import { cleanup, render, screen } from "@testing-library/react";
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

test("is framed to centre the artwork: viewBox 0 0 1721 574, no width/height", () => {
  const { container } = render(<AnimatedLogo />);
  for (const svg of copies(container)) {
    expect(svg.getAttribute("viewBox")).toBe("0 0 1721 574");
    expect(svg).not.toHaveAttribute("width");
    expect(svg).not.toHaveAttribute("height");
  }
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveClass(
    "aspect-[1721/574]",
  );
});

test("the variant comes from ?logo= and defaults to a", () => {
  const { unmount } = render(<AnimatedLogo />);
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveAttribute(
    "data-variant",
    "a",
  );
  unmount();
  window.history.pushState({}, "", "/?logo=b");
  render(<AnimatedLogo />);
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveAttribute(
    "data-variant",
    "b",
  );
  window.history.pushState({}, "", "/?logo=zzz");
  cleanup();
  render(<AnimatedLogo />);
  expect(screen.getByRole("img", { name: "finpanel" })).toHaveAttribute(
    "data-variant",
    "a",
  );
  window.history.pushState({}, "", "/");
});

test("both variants are styled", () => {
  expect(css).toContain('.animated-logo[data-variant="a"]');
  expect(css).toContain('.animated-logo[data-variant="b"]');
});
