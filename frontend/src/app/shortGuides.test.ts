import en from "@/shared/i18n/en.json";
import { SHORT_GUIDES } from "./shortGuides";

type Tree = { [k: string]: string | Tree };

/** The copy at a dotted key: a string, a subtree, or undefined. */
function at(key: string): string | Tree | undefined {
  let node: string | Tree | undefined = en as unknown as Tree;
  for (const part of key.split(".")) {
    if (typeof node !== "object") return undefined;
    node = node[part];
  }
  return node;
}

describe.each(Object.values(SHORT_GUIDES))("the $id guide", (guide) => {
  test("has one line of copy per step, and none past the last", () => {
    guide.steps.forEach((_, i) =>
      expect(typeof at(`${guide.prefix}.${i + 1}`), `step ${i + 1}`).toBe(
        "string",
      ),
    );
    expect(at(`${guide.prefix}.${guide.steps.length + 1}`)).toBe(undefined);
  });

  test("has its title, its button's label and its link", () => {
    expect(typeof at(guide.title)).toBe("string");
    expect(at(guide.open)).toMatch(/: step by step$/);
    expect(guide.link).toBeDefined();
    expect(typeof at(guide.link!.text)).toBe("string");
    expect(at(guide.link!.href)).toMatch(/^https:\/\//);
  });

  test("every screenshot has its alt text and a WebP file name", () => {
    for (const shot of guide.steps.flatMap((s) => s.shots)) {
      expect(guide.shotsBase).toMatch(/^\/guide\/.+\/$/);
      expect(shot.file).toMatch(/^[a-z0-9]+-[0-9]{2}-[a-z0-9-]+\.webp$/);
      expect(typeof at(guide.altKey!(shot)), shot.file).toBe("string");
    }
  });
});

// Not loaded: only the names are read.
const files = import.meta.glob("/public/guide/**/*.webp");

test("every screenshot a guide names is there", () => {
  const present = new Set(
    Object.keys(files).map((path) => path.replace(/^\/public/, "")),
  );
  for (const guide of Object.values(SHORT_GUIDES))
    for (const shot of guide.steps.flatMap((s) => s.shots))
      expect(present, shot.file).toContain(`${guide.shotsBase}${shot.file}`);
});
