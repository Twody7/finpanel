import { expect, test } from "vitest";
import config from "./vite.config";

// nginx's CSP has no font-src, so default-src 'self' applies and a font inlined as a data: URL
// is refused (an error in the console on every page). Fonts must ship as files.
// Only the file name matters here; the content argument is never read.
type InlineLimit = (file: string, content: never) => boolean | undefined;

test("the build never inlines a font as a data: URL", () => {
  const limit = config.build?.assetsInlineLimit as InlineLimit;
  for (const file of ["a.woff2", "b.woff", "c.ttf", "d.otf"])
    expect(limit(file, undefined as never)).toBe(false);
});

test("other small assets keep Vite's default", () => {
  const limit = config.build?.assetsInlineLimit as InlineLimit;
  expect(limit("icon.svg", undefined as never)).toBeUndefined();
});
