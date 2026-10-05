import { memo, useState } from "react";
import lightRaw from "@/assets/brand/finpanel-logo-horizontal.svg?raw";
import darkRaw from "@/assets/brand/finpanel-logo-horizontal-dark.svg?raw";
import "@/styles/logo.css";

/** The only inline-style properties the kit's files use, all valid SVG presentation attributes. */
const PRESENTATION = new Set([
  "font-weight",
  "font-size",
  "font-family",
  "letter-spacing",
  "fill",
]);

const escapeAttr = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * Prepares one of the kit's SVG files for inlining, once at module load. Nothing is redrawn:
 *  - gradient ids get a per-copy suffix, because both theme copies sit in the DOM and the
 *    hidden one would otherwise break the visible one's `url(#id)` references;
 *  - `style="a:b"` becomes `a="b"`, because production's `style-src 'self'` blocks inline
 *    styles in injected markup;
 *  - the Inkscape-only `sodipodi:namedview` element is dropped;
 *  - the root viewBox is reframed to the artwork's own extent plus equal clear space (the
 *    files carry 64 units on the left and 391 on the right, which reads as off-centre);
 *    paths are untouched, and any width/height on the root is dropped;
 *  - the svg is hidden from assistive tech, the wrapper carries the one accessible name.
 */
function prepare(raw: string, suffix: string): string {
  let svg = raw.replace(/<sodipodi:namedview[\s\S]*?\/>/, "");
  svg = svg.replace(/\bstyle="([^"]*)"/g, (_m, decls: string) =>
    decls
      .split(/;(?![^(]*\))/)
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const i = d.indexOf(":");
        const prop = d.slice(0, i).trim();
        if (!PRESENTATION.has(prop))
          throw new Error(`logo: "${prop}" is not a presentation attribute`);
        return `${prop}="${escapeAttr(d.slice(i + 1).trim())}"`;
      })
      .join(" "),
  );
  svg = svg.replace(
    /\b(roofGradient|bar[123]Gradient)\b/g,
    (id) => `${id}${suffix}`,
  );
  svg = svg.replace(/<svg\b[^>]*>/, (tag) =>
    tag
      .replace(/\s(?:width|height)="[^"]*"/g, "")
      .replace(/viewBox="[^"]*"/, 'viewBox="0 0 1721 574"')
      .replace("<svg", '<svg aria-hidden="true" focusable="false"'),
  );
  return svg;
}

const LIGHT = prepare(lightRaw, "-l");
const DARK = prepare(darkRaw, "-d");

/**
 * The horizontal logo that builds itself once on mount (see styles/logo.css). Both theme
 * copies are rendered and CSS shows the active one. The wrapper reserves the artwork's
 * 1721:574 box so nothing shifts, and carries the size via `className` (height).
 */
export const AnimatedLogo = memo(function AnimatedLogo({
  className = "h-20",
}: {
  className?: string;
}) {
  // TEMP: A/B preview, remove before merge
  const [variant] = useState(() =>
    new URLSearchParams(window.location.search).get("logo") === "b" ? "b" : "a",
  );
  return (
    <span
      role="img"
      aria-label="finpanel"
      data-variant={variant}
      className={`animated-logo block aspect-[1721/574] [&>span]:h-full [&_svg]:h-full [&_svg]:w-auto ${className}`}
    >
      <span
        className="block dark:hidden"
        dangerouslySetInnerHTML={{ __html: LIGHT }}
      />
      <span
        className="hidden dark:block"
        dangerouslySetInnerHTML={{ __html: DARK }}
      />
    </span>
  );
});
