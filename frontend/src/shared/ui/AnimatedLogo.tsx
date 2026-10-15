import { memo } from "react";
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
 *  - the root viewBox is reframed to the artwork's measured ink bounds plus 64 units of clear space on every
 *    side (the files carry far more on the right, which reads as off-centre);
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
      .replace(/viewBox="[^"]*"/, 'viewBox="18.7 36.4 1702.1 544.8"')
      .replace("<svg", '<svg aria-hidden="true" focusable="false"'),
  );
  return svg;
}

const LIGHT = prepare(lightRaw, "-l");
const DARK = prepare(darkRaw, "-d");

/**
 * The horizontal logo that builds itself once on mount (see styles/logo.css); with `loop` it
 * repeats for three builds and then stays still (the sign-in page). Both theme
 * copies are rendered and CSS shows the active one. The wrapper reserves the artwork's
 * 1702.1:544.8 box so nothing shifts, and carries the size via `className` (height).
 */
export const AnimatedLogo = memo(function AnimatedLogo({
  className = "h-20",
  loop = false,
}: {
  className?: string;
  loop?: boolean;
}) {
  return (
    <span
      role="img"
      aria-label="finpanel"
      className={`animated-logo${loop ? " animated-logo--loop" : ""} block aspect-[1702.1/544.8] [&>span]:h-full [&_svg]:overflow-visible [&_svg]:h-full [&_svg]:w-auto ${className}`}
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
