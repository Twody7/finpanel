import en from "@/shared/i18n/en.json";
import labelsSource from "./googleLabels.ts?raw";
import { GOOGLE_LABELS, GOOGLE_URLS, LABELS_CHECKED_ON } from "./googleLabels";
import {
  ALL_DRIVE_SHOTS,
  DRIVE_STEPS,
  DRIVE_TROUBLESHOOT,
  driveAltKey,
} from "./steps";

type Tree = { [k: string]: string | Tree };

/** Every string under `prefix`, as [dotted key, value]. */
function strings(tree: Tree, prefix: string): [string, string][] {
  return Object.entries(tree).flatMap(([k, v]) =>
    typeof v === "string"
      ? [[`${prefix}.${k}`, v] as [string, string]]
      : strings(v, `${prefix}.${k}`),
  );
}

const at = (path: string): Tree =>
  path
    .split(".")
    .reduce<Tree>((node, k) => node[k] as Tree, en as unknown as Tree);

// Every new string this feature adds is held to the copy rules here.
const copy = [
  ...strings(at("gdrive"), "gdrive"),
  ...strings(at("backup.drive"), "backup.drive"),
  ...strings(at("backup.restore"), "backup.restore"),
  ...strings(at("restarting"), "restarting"),
  ...strings(at("setup.start"), "setup.start"),
  ...strings(at("setup.restore"), "setup.restore"),
];
const guide = strings(at("gdrive.guide"), "gdrive.guide");
const keys = new Set(guide.map(([k]) => k));

test("no Google Drive, restore or restart copy ends in an ellipsis", () => {
  expect(copy.filter(([, v]) => /(…|\.\.\.)\s*$/.test(v))).toEqual([]);
});

test("every placeholder in the guide is a Google label or a value the guide passes", () => {
  const data = new Set(["n", "total", "title", "alt", "month"]);
  const unknown = guide.flatMap(([key, v]) =>
    [...v.matchAll(/\{\{(\w+)\}\}/g)]
      .map((m) => m[1]!)
      .filter((name) => !(name in GOOGLE_LABELS) && !data.has(name))
      .map((name) => `${key}: {{${name}}}`),
  );
  expect(unknown).toEqual([]);
});

test("Google's long labels are quoted from googleLabels.ts, not typed into the copy", () => {
  const long = Object.values(GOOGLE_LABELS).filter((l) => l.length > 20);
  const typed = guide.filter(
    ([key, v]) =>
      !key.startsWith("gdrive.guide.alt.") && long.some((l) => v.includes(l)),
  );
  expect(typed).toEqual([]);
});

test("the guide's own sentences use no jargon (Google's labels may)", () => {
  const jargon = guide.filter(([, v]) =>
    /\b(server|instance|console|OAuth)\b/i.test(v),
  );
  expect(jargon).toEqual([]);
});

test("eight steps, each with a title, its why, do lines and a done line", () => {
  expect(DRIVE_STEPS.map((s) => s.id)).toEqual([
    "project",
    "api",
    "app",
    "access",
    "publish",
    "client",
    "paste",
    "connect",
  ]);
  const steps = at("gdrive.guide.steps");
  for (const s of DRIVE_STEPS) {
    const node = steps[s.id] as Tree;
    expect(typeof node.title, s.id).toBe("string");
    expect(typeof node.done, s.id).toBe("string");
    for (let i = 1; i <= s.doCount; i++)
      expect(typeof node[`do${i}`], `${s.id}.do${i}`).toBe("string");
    expect(
      node[`do${s.doCount + 1}`],
      `${s.id} has more do lines than doCount`,
    ).toBeUndefined();
    expect(typeof node.why === "string", `${s.id}.why`).toBe(!!s.why);
    // A step opens a Google page exactly when its link has a label.
    expect(typeof node.open === "string", `${s.id}.open`).toBe(!!s.url);
    expect(typeof node.after === "string", `${s.id}.after`).toBe(!!s.after);
    expect(typeof node.goToField === "string", `${s.id}.goToField`).toBe(
      !!s.goToField,
    );
  }
  // Every step explains itself but paste, which only carries values across.
  expect(DRIVE_STEPS.filter((s) => !s.why).map((s) => s.id)).toEqual(["paste"]);
  expect(DRIVE_STEPS.filter((s) => s.goToField).map((s) => s.id)).toEqual([
    "paste",
  ]);
  expect(DRIVE_STEPS.filter((s) => s.after).map((s) => s.id)).toEqual([
    "connect",
  ]);
});

test("each Google step opens its own page of the Google Cloud site", () => {
  const urls = DRIVE_STEPS.flatMap((s) => (s.url ? [s.url] : []));
  expect(urls).toHaveLength(6);
  expect(new Set(urls).size).toBe(urls.length);
  for (const url of urls)
    expect(url.startsWith("https://console.cloud.google.com/")).toBe(true);
  expect(Object.values(GOOGLE_URLS)).toEqual(expect.arrayContaining(urls));
});

test("the troubleshooting questions each have an answer", () => {
  expect(DRIVE_TROUBLESHOOT).toEqual([
    "weekly",
    "rejected",
    "unverified",
    "apiOff",
    "lostSecret",
  ]);
  for (const q of DRIVE_TROUBLESHOOT) {
    expect(keys.has(`gdrive.guide.troubleshoot.${q}.q`), q).toBe(true);
    expect(keys.has(`gdrive.guide.troubleshoot.${q}.a`), q).toBe(true);
  }
  expect(keys.has("gdrive.guide.troubleshoot.title")).toBe(true);
});

test("the labels were checked in a real month", () => {
  expect(LABELS_CHECKED_ON).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
});

test("every label and page was checked on Google's live pages: no VERIFY marker is left", () => {
  expect(labelsSource).not.toMatch(/\/\/.*\bVERIFY\b/);
  expect(labelsSource).not.toMatch(/\bVERIFY\b\s*\*\//);
});

// ---------------------------------------------------------------------------------------------
// What Google's pages ask for, as checked live

/** A step's copy as the panel reads it, Google's labels filled in, in order. */
const stepText = (id: string, keys: string[]) => {
  const node = at(`gdrive.guide.steps.${id}`);
  return keys
    .map((k) =>
      (node[k] as string).replace(
        /\{\{(\w+)\}\}/g,
        (_, n: string) => GOOGLE_LABELS[n as keyof typeof GOOGLE_LABELS],
      ),
    )
    .join("\n");
};
const doLines = (id: string) => {
  const step = DRIVE_STEPS.find((s) => s.id === id)!;
  return stepText(
    id,
    Array.from({ length: step.doCount }, (_, i) => `do${i + 1}`),
  );
};
/** Each needle found after the one before it. */
function inOrder(text: string, needles: string[]) {
  let from = 0;
  for (const needle of needles) {
    const at = text.indexOf(needle, from);
    expect(at, `"${needle}" after position ${from}`).toBeGreaterThanOrEqual(0);
    from = at + needle.length;
  }
}
const L = GOOGLE_LABELS;

test("registering follows the wizard's order: app information, audience, contact, finish", () => {
  inOrder(doLines("app"), [
    L.getStarted,
    L.appName,
    L.supportEmail,
    L.next,
    L.external,
    L.next,
    "contact",
    L.next,
    "user data policy",
    L.continue,
    L.create,
  ]);
});

test("publishing first fills Branding's links, with finpanel's GitHub pages, and no logo", () => {
  // The step opens Branding itself: its links are what Publish app waits for.
  expect(DRIVE_STEPS.find((s) => s.id === "publish")!.url).toBe(
    GOOGLE_URLS.branding,
  );
  const text = doLines("publish");
  inOrder(text, [
    L.appLogo,
    L.appDomain,
    "https://github.com/Twody7/finpanel",
    L.homePage,
    "https://github.com/Twody7/finpanel/blob/main/docs/legal/privacy.md",
    L.privacyLink,
    "https://github.com/Twody7/finpanel/blob/main/docs/legal/terms.md",
    L.termsLink,
    "github.com",
    L.authorizedDomain,
    L.save,
    L.audience,
    L.publishApp,
    L.confirm,
  ]);
  // A finpanel with its own https address may use its own pages instead.
  expect(text).toContain("/legal/privacy");
  expect(text).toContain("/legal/terms");
  expect(text).toContain("ts.net");
  // A logo makes Google review the app: it is left empty.
  expect(text).toMatch(new RegExp(`"${L.appLogo}" empty`));
});

test("creating the client leaves the AI agent box alone and keeps the secret before OK", () => {
  const text = doLines("client");
  inOrder(text, [L.createClient, L.appType, L.tvsClient, L.name]);
  expect(text).toMatch(new RegExp(`"${L.aiAgent}" unticked`));
  expect(text).toContain("only this once");
  inOrder(text, [L.downloadJson, L.ok]);
});

test("connecting goes straight to Allow; the unverified detour is a troubleshooting answer", () => {
  const main = stepText("connect", ["why", "do1", "do2", "do3", "done"]);
  expect(main).toContain(`"${L.allow}"`);
  expect(main).toContain(`"${L.continue}"`);
  expect(main).not.toContain(L.advanced);
  expect(main).not.toContain(L.goToApp);
  expect(main).not.toMatch(/verif/i);
  const answer = at("gdrive.guide.troubleshoot.unverified");
  expect(answer.a).toContain("{{advanced}}");
  expect(answer.a).toContain("{{goToApp}}");
});

test("a client that was just created may take a while: the rejected answer says to wait", () => {
  const answer = at("gdrive.guide.troubleshoot.rejected").a as string;
  expect(answer).toMatch(/5 minutes to a few hours/);
});

test("every screenshot has alt text and a gd- WebP name, and lists only real labels", () => {
  expect(ALL_DRIVE_SHOTS.map((s) => s.file)).toEqual([
    "gd-01-new-project.webp",
    "gd-02-enable-drive-api.webp",
    "gd-03-get-started.webp",
    "gd-04-scope-drive-file.webp",
    "gd-05-publish-app.webp",
    "gd-06-client-type.webp",
    "gd-07-client-created.webp",
  ]);
  for (const shot of ALL_DRIVE_SHOTS) {
    expect(shot.file).toMatch(/^gd-[0-9]{2}-[a-z0-9-]+\.webp$/);
    expect(keys.has(driveAltKey(shot)), driveAltKey(shot)).toBe(true);
    for (const label of shot.labels)
      expect(GOOGLE_LABELS).toHaveProperty(label);
  }
});

// ---------------------------------------------------------------------------------------------
// The screenshots on disk

/** A WebP's pixel size, from the first 30 bytes of its header (lossy, lossless or extended). */
function webpSize(b: Uint8Array): { width: number; height: number } | null {
  const tag = (at: number) => String.fromCharCode(...b.slice(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP") return null;
  const u16 = (at: number) => b[at]! | (b[at + 1]! << 8);
  const u24 = (at: number) => u16(at) | (b[at + 2]! << 16);
  switch (tag(12)) {
    case "VP8X":
      return { width: u24(24) + 1, height: u24(27) + 1 };
    case "VP8L": {
      const bits = (u24(21) | (b[24]! << 24)) >>> 0;
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    case "VP8 ":
      return { width: u16(26) & 0x3fff, height: u16(28) & 0x3fff };
    default:
      return null;
  }
}

test("webpSize reads each kind of WebP header", () => {
  const header = (chunk: string, body: number[]) => {
    const b = new Uint8Array(30);
    b.set(
      [..."RIFF"].map((c) => c.charCodeAt(0)),
      0,
    );
    b.set(
      [..."WEBP"].map((c) => c.charCodeAt(0)),
      8,
    );
    b.set(
      [...chunk].map((c) => c.charCodeAt(0)),
      12,
    );
    b.set(body, 20);
    return b;
  };
  // Extended: 24-bit width-1 and height-1 at 24 and 27 (1600 x 1000).
  expect(
    webpSize(header("VP8X", [0, 0, 0, 0, 0x3f, 0x06, 0, 0xe7, 0x03, 0])),
  ).toEqual({ width: 1600, height: 1000 });
  // Lossless: 0x2f, then 14-bit width-1 and height-1 packed little-endian (1600 x 1000).
  const bits = 1599 | (999 << 14);
  expect(
    webpSize(
      header("VP8L", [
        0x2f,
        bits & 0xff,
        (bits >> 8) & 0xff,
        (bits >> 16) & 0xff,
        (bits >>> 24) & 0xff,
      ]),
    ),
  ).toEqual({ width: 1600, height: 1000 });
  // Lossy: a frame tag, the start code, then 16-bit width and height (1600 x 1000).
  expect(
    webpSize(
      header("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x40, 0x06, 0xe8, 0x03]),
    ),
  ).toEqual({ width: 1600, height: 1000 });
  expect(webpSize(new Uint8Array(30))).toBeNull();
});

// The screenshots that exist, as data URLs (base64 is 4 characters per 3 bytes).
const files = import.meta.glob<string>("/public/guide/google-drive/*.webp", {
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

/**
 * A screenshot not captured yet (`capturedOn: null`) shows a placeholder and has no file. The
 * capture (Task 13 of the plan) adds the file and sets its month and real size in the same
 * change, so the manifest never claims a picture it doesn't have, nor the reverse.
 */
test("every screenshot was taken", () => {
  expect(ALL_DRIVE_SHOTS.filter((s) => s.capturedOn === null)).toEqual([]);
});

test("a captured screenshot exists at its real size and at most 250 KB; a pending one has no file", () => {
  for (const shot of ALL_DRIVE_SHOTS) {
    if (shot.capturedOn === null) {
      expect(
        present.has(shot.file),
        `${shot.file} exists: set its capturedOn, width and height`,
      ).toBe(false);
      continue;
    }
    expect(shot.capturedOn, shot.file).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    const file = present.get(shot.file);
    expect(file, `${shot.file} is missing`).toBeDefined();
    expect(file!.bytes, shot.file).toBeLessThanOrEqual(250 * 1024);
    expect(file!.size, `${shot.file}'s width and height`).toEqual({
      width: shot.width,
      height: shot.height,
    });
  }
});
