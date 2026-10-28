import en from "@/shared/i18n/en.json";
import { ALL_BROKER_SHOTS, BROKER_GUIDE, brokerAltKey } from "./steps";

type Tree = { [k: string]: string | Tree };
const at = (path: string): Tree =>
  path
    .split(".")
    .reduce<Tree>((node, k) => node[k] as Tree, en as unknown as Tree);
const guide = at("investments.import.guide");

test("every step has its words, and every screenshot its alt text and a WebP name", () => {
  for (const [broker, def] of Object.entries(BROKER_GUIDE)) {
    const words = guide[broker] as Tree;
    def.steps.forEach((_, i) =>
      expect(typeof words[String(i + 1)], `${broker}.${i + 1}`).toBe("string"),
    );
    expect(words[String(def.steps.length + 1)], `${broker} extra step`).toBe(
      undefined,
    );
    expect(typeof words.lead === "string", `${broker}.lead`).toBe(def.lead);
  }
  expect(ALL_BROKER_SHOTS).toHaveLength(7);
  for (const shot of ALL_BROKER_SHOTS) {
    expect(shot.file).toMatch(/^(xtb|degiro)-[0-9]{2}-[a-z0-9-]+\.webp$/);
    expect(shot.capturedOn).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    const key = brokerAltKey(shot).replace("investments.import.guide.", "");
    expect(typeof (guide.alt as Tree)[key.replace("alt.", "")], key).toBe(
      "string",
    );
  }
});

/** A lossy WebP's pixel size, from its header (these screenshots are all lossy). */
function webpSize(b: Uint8Array) {
  const tag = (at: number) => String.fromCharCode(...b.slice(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP" || tag(12) !== "VP8 ") return null;
  const u16 = (at: number) => b[at]! | (b[at + 1]! << 8);
  return { width: u16(26) & 0x3fff, height: u16(28) & 0x3fff };
}

const files = import.meta.glob<string>("/public/guide/brokers/*.webp", {
  query: "?inline",
  import: "default",
  eager: true,
});
const present = new Map(
  Object.entries(files).map(([path, dataUrl]) => {
    const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    const head = Uint8Array.from(atob(b64.slice(0, 40)), (c) =>
      c.charCodeAt(0),
    );
    return [
      path.split("/").at(-1)!,
      { bytes: Math.floor((b64.length * 3) / 4), size: webpSize(head) },
    ];
  }),
);

test("every screenshot exists at its stated size and at most 250 KB, and none is unused", () => {
  for (const shot of ALL_BROKER_SHOTS) {
    const file = present.get(shot.file);
    expect(file, `${shot.file} is missing`).toBeDefined();
    expect(file!.bytes, shot.file).toBeLessThanOrEqual(250 * 1024);
    expect(file!.size, `${shot.file}'s width and height`).toEqual({
      width: shot.width,
      height: shot.height,
    });
  }
  expect([...present.keys()].sort()).toEqual(
    ALL_BROKER_SHOTS.map((s) => s.file).sort(),
  );
});
