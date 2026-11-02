import en from "@/shared/i18n/en.json";
import {
  ALL_KRAKEN_SHOTS,
  KRAKEN_GUIDE,
  KRAKEN_SHORT_GUIDE,
  krakenAltKey,
} from "./steps";

type Tree = { [k: string]: string | Tree };
const guide = (en as unknown as { accounts: { kraken: { guide: Tree } } })
  .accounts.kraken.guide;

test("every step has its words, and every screenshot its alt text and a WebP name", () => {
  KRAKEN_GUIDE.steps.forEach((_, i) =>
    expect(typeof guide[String(i + 1)], `step ${i + 1}`).toBe("string"),
  );
  expect(guide[String(KRAKEN_GUIDE.steps.length + 1)]).toBe(undefined);
  for (const shot of ALL_KRAKEN_SHOTS) {
    expect(shot.file).toMatch(/^kraken-[0-9]{2}-[a-z0-9-]+\.webp$/);
    expect(shot.capturedOn).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    const key = krakenAltKey(shot).replace("accounts.kraken.guide.alt.", "");
    expect(typeof (guide.alt as Tree | undefined)?.[key], key).toBe("string");
  }
});

const files = import.meta.glob<string>("/public/guide/kraken/*.webp", {
  query: "?inline",
  import: "default",
  eager: true,
});

test("every screenshot exists and none is unused", () => {
  const present = Object.keys(files).map((path) => path.split("/").at(-1)!);
  expect(present.sort()).toEqual(ALL_KRAKEN_SHOTS.map((s) => s.file).sort());
});

test("the side panel has its title, the card's button its label, and step 1 Kraken's site", () => {
  expect(guide.title).toBe("Set up Kraken");
  expect(guide.open).toBe("Set up Kraken: step by step");
  const link = guide.link as Tree;
  expect(link.text).toBe("pro.kraken.com");
  expect(link.href).toBe("https://pro.kraken.com");
  expect(KRAKEN_SHORT_GUIDE.steps).toBe(KRAKEN_GUIDE.steps);
});
