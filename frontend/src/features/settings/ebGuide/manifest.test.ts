import en from "@/shared/i18n/en.json";
import { EB_LABELS } from "./ebLabels";
import {
  ALL_SHOTS,
  altKey,
  shotsFor,
  STEPS,
  stepsFor,
  type Env,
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

const settings = at("settings");
const guideCopy = strings(at("settings.ebGuide"), "settings.ebGuide");
const ebCopy = [
  ...guideCopy,
  ...strings(at("settings.eb"), "settings.eb"),
  ...strings(at("settings.probe"), "settings.probe"),
];

test("no guide, Enable Banking or test-result text ends in an ellipsis", () => {
  const trailing = ebCopy.filter(([, v]) => /(…|\.\.\.)\s*$/.test(v));
  expect(trailing).toEqual([]);
});

test('finpanel says "redirect URL", never "callback URL"', () => {
  const hits = strings(en as unknown as Tree, "").filter(([, v]) =>
    /callback (URL|address)/i.test(v),
  );
  expect(hits).toEqual([]);
});

test("every placeholder in the guide's copy is an Enable Banking label or a value the guide passes", () => {
  // The values the components fill in themselves (numbers, addresses, dates).
  const data = new Set([
    "n",
    "total",
    "title",
    "date",
    "url",
    "month",
    "alt",
    "detailsStep",
    "policiesStep",
    "startStep",
    "appIdStep",
    "linkStep",
    "envButton",
    "openEb",
  ]);
  const unknown = guideCopy.flatMap(([key, v]) =>
    [...v.matchAll(/\{\{(\w+)\}\}/g)]
      .map((m) => m[1]!)
      .filter((name) => !(name in EB_LABELS) && !data.has(name))
      .map((name) => `${key}: {{${name}}}`),
  );
  expect(unknown).toEqual([]);
});

test("Enable Banking's labels are quoted from ebLabels.ts, not typed into the copy", () => {
  // The long, distinctive ones: a rename upstream must be a one-line change.
  const long = Object.values(EB_LABELS).filter((l) => l.length > 20);
  const typed = guideCopy.filter(
    ([key, v]) =>
      !key.startsWith("settings.ebGuide.alt.") &&
      long.some((l) => v.includes(l)),
  );
  expect(typed).toEqual([]);
});

test("every step has a title, and Production has 9 steps where Sandbox has 7", () => {
  const steps = at("settings.ebGuide.steps");
  for (const s of STEPS)
    expect(typeof (steps[s.id] as Tree).title).toBe("string");
  expect(stepsFor("production")).toHaveLength(9);
  expect(stepsFor("sandbox").map((s) => s.id)).toEqual([
    "choose",
    "start",
    "key",
    "details",
    "certificate",
    "appId",
    "connect",
  ]);
});

test("every screenshot has alt text and a WebP name, and lists only real labels", () => {
  const keys = new Set(strings(settings, "settings").map(([k]) => k));
  for (const shot of ALL_SHOTS) {
    expect(shot.file).toMatch(/^[a-z0-9-]+\.webp$/);
    expect(keys.has(altKey(shot)), altKey(shot)).toBe(true);
    for (const label of shot.labels) expect(EB_LABELS).toHaveProperty(label);
  }
});

const ENVS: Env[] = ["sandbox", "production"];
const other = (env: Env): Env => (env === "sandbox" ? "production" : "sandbox");

test("each environment shows its own screenshots, step by step", () => {
  const shown = (env: Env) =>
    Object.fromEntries(
      stepsFor(env).map((s) => [s.id, shotsFor(s, env).map((x) => x.file)]),
    );
  expect(shown("sandbox")).toEqual({
    choose: [],
    start: ["eb-01-api-applications.webp", "eb-02s-environment-sandbox.webp"],
    key: ["eb-03-key-option.webp"],
    details: ["eb-04s-details-sandbox.webp"],
    certificate: ["eb-05s-certificate-register-sandbox.webp"],
    appId: ["eb-06s-new-card-sandbox.webp"],
    connect: ["app-accounts-connect.webp"],
  });
  expect(shown("production")).toEqual({
    choose: [],
    policies: [],
    start: ["eb-01-api-applications.webp", "eb-02-environment.webp"],
    key: ["eb-03-key-option.webp"],
    details: ["eb-04-details.webp"],
    certificate: ["eb-05-certificate-register.webp"],
    appId: ["eb-06-new-card.webp"],
    link: [
      "eb-07-card-restricted.webp",
      "eb-08-link-choose-bank.webp",
      "eb-09-linked-accounts.webp",
    ],
    connect: ["app-accounts-connect.webp"],
  });
});

test("a Sandbox step never shows a Production screenshot, nor the reverse", () => {
  for (const env of ENVS)
    for (const step of stepsFor(env))
      for (const shot of shotsFor(step, env))
        expect(shot.only, `${step.id}: ${shot.file}`).not.toBe(other(env));
});

test("a screenshot showing an environment's button is that environment's only", () => {
  for (const shot of ALL_SHOTS) {
    if (shot.labels.includes("envSandbox"))
      expect(shot.only, shot.file).toBe("sandbox");
    if (shot.labels.includes("envProduction"))
      expect(shot.only, shot.file).toBe("production");
  }
});

test("a Sandbox screenshot is named for it, and stands in for a Production one in the same step", () => {
  for (const shot of ALL_SHOTS)
    expect(shot.file.endsWith("-sandbox.webp"), shot.file).toBe(
      shot.only === "sandbox",
    );
  for (const step of STEPS.filter((s) => !s.only)) {
    const has = (env: Env) => step.shots.some((s) => s.only === env);
    expect(has("production"), step.id).toBe(has("sandbox"));
  }
});

// The screenshots that exist, with their sizes in bytes (base64 is 4 characters per 3 bytes).
const files = import.meta.glob<string>("/public/guide/enable-banking/*.webp", {
  query: "?inline",
  import: "default",
  eager: true,
});
const present = new Map(
  Object.entries(files).map(([path, dataUrl]) => [
    path.split("/").at(-1)!,
    Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4),
  ]),
);

/**
 * Not captured yet: the guide shows a placeholder for these. Each capture task takes its files
 * off this list, and the test below fails while a listed file exists, so it can only shrink.
 */
const AWAITING_CAPTURE = ["eb-08-link-choose-bank.webp"];

test("every screenshot exists (or is awaiting capture) and is at most 250 KB", () => {
  for (const shot of ALL_SHOTS) {
    if (AWAITING_CAPTURE.includes(shot.file)) {
      expect(
        present.has(shot.file),
        `${shot.file} exists: take it off the list`,
      ).toBe(false);
      continue;
    }
    expect(present.has(shot.file), `${shot.file} is missing`).toBe(true);
    expect(present.get(shot.file)!).toBeLessThanOrEqual(250 * 1024);
  }
});
