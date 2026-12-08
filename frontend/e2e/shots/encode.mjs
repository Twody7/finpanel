// `make screenshots`, last step: turns what the shots specs wrote to e2e/shots/.out/ into the
// committed files. Each file's path under .out/ is its path in the repository.
// - <path>.png -> <path>.webp: encoded by Chromium's own WebP encoder (canvas), so neither
//   sharp nor libwebp is needed. At most 1600px wide, and at most 250 KB (the guide's manifest
//   test holds the guide's to that): the quality steps down until it fits. A canvas writes no
//   metadata, so nothing about the capturing machine travels with the image.
// - <path>@<start>.webm -> <path>.gif: ffmpeg, from <start> seconds in (the specs name the
//   moment the page was ready), 12 fps, one palette for the clip, narrowed until it is 3 MB at
//   most where it can be, and never above 4 MB.
// It writes exactly the files in SHOTS, the ones the shots specs capture. A capture that is
// missing one of them (or holds one SHOTS doesn't name) stops it before anything is encoded,
// so an empty or partial run never touches the repository. Everything is encoded into a
// staging folder first. Only when every file is within its limit are they copied over the
// committed ones; otherwise nothing in the repository changes and it exits non-zero. Then the
// files in RETIRED (shots a spec no longer takes) are removed. Nothing else is ever deleted:
// a hand-made image beside these, or the guide's Enable Banking screenshots, stays.
// Prints what it wrote and what it removed.
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, ".out");
const REPO = join(here, "..", "..", "..");
const MAX_WIDTH = 1600;
const WEBP_MAX = 250 * 1024;
const GIF_MAX = 4 * 1024 * 1024;
// What a GIF aims for: the README loads them all. It narrows until it gets there, and fails
// only above GIF_MAX.
const GIF_AIM = 3 * 1024 * 1024;
const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
// Every committed file the shots specs produce, by its path from the repository root. Add a
// shot here when a spec captures a new one; when a spec drops one, move it to RETIRED.
const SHOTS = [
  "docs/images/readme/hero-home.webp",
  "docs/images/app/accounts.webp",
  "docs/images/app/backups.webp",
  "docs/images/app/drive-backups.webp",
  "docs/images/app/eb-guide-docked.webp",
  "docs/images/app/expenses-triage.gif",
  "docs/images/app/home.webp",
  "docs/images/app/import.webp",
  "docs/images/app/investments.webp",
  "docs/images/app/monthly-plan.gif",
  "docs/images/app/net-worth.webp",
  "docs/images/app/rules.webp",
  "docs/images/app/tracker.webp",
  "docs/images/app/utilities.webp",
  "frontend/public/guide/enable-banking/app-accounts-connect.webp",
];
// Files earlier specs produced and the current ones don't: removed when present.
const RETIRED = [
  // The README shows every image dark, under the plain name: no light twin, no -dark file.
  "docs/images/readme/hero-home-dark.webp",
  "docs/images/app/eb-guide-docked-dark.webp",
  // Nothing showed these.
  "docs/images/app/eb-card.webp",
  "docs/images/app/eb-connected.webp",
  "docs/images/app/eb-guide-phone.webp",
  // The README no longer shows the welcome tour.
  "docs/images/app/welcome-tour.gif",
];
const posix = (path) => path.split(sep).join("/");

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "video" ? [] : walk(p);
    return [p];
  });
}

const files = existsSync(OUT) ? walk(OUT) : [];
// The committed path each captured file becomes.
const produced = files
  .map((f) => posix(relative(OUT, f)))
  .map((p) => p.replace(/\.png$/, ".webp").replace(/@[\d.]+\.webm$/, ".gif"));
const missing = SHOTS.filter((p) => !produced.includes(p));
const unknown = produced.filter((p) => !SHOTS.includes(p));
if (missing.length || unknown.length) {
  if (missing.length)
    console.error(
      `The capture is incomplete, so nothing was written or removed. Missing: ${missing.join(", ")}`,
    );
  if (unknown.length)
    console.error(
      `Captured files SHOTS doesn't name, so nothing was written: ${unknown.join(", ")}. Add them to SHOTS in encode.mjs.`,
    );
  process.exit(1);
}
const STAGE = mkdtempSync(join(tmpdir(), "finpanel-shots-"));
/** [path from the repository root, size, dimensions], each staged under STAGE at that path. */
const written = [];
let failed = false;

const browser = await chromium.launch();
const page = await browser.newPage();
for (const file of files.filter((f) => f.endsWith(".png"))) {
  const target = join(STAGE, relative(OUT, file)).replace(/\.png$/, ".webp");
  const png = readFileSync(file).toString("base64");
  let out = null;
  for (const quality of [0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6]) {
    out = await page.evaluate(
      async ({ png, quality, maxWidth }) => {
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(
          new Blob([bytes], { type: "image/png" }),
        );
        const scale = Math.min(1, maxWidth / bitmap.width);
        const width = Math.round(bitmap.width * scale);
        const height = Math.round(bitmap.height * scale);
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, width, height);
        const blob = await canvas.convertToBlob({
          type: "image/webp",
          quality,
        });
        const buf = new Uint8Array(await blob.arrayBuffer());
        let s = "";
        for (let i = 0; i < buf.length; i += 0x8000)
          s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return { data: btoa(s), width, height, size: buf.length };
      },
      { png, quality, maxWidth: MAX_WIDTH },
    );
    if (out.size <= WEBP_MAX) break;
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(out.data, "base64"));
  if (out.size > WEBP_MAX) failed = true;
  written.push([
    relative(STAGE, target),
    out.size,
    `${out.width}x${out.height}`,
  ]);
}
await browser.close();

for (const file of files.filter((f) => f.endsWith(".webm"))) {
  const match = /^(.*)@([\d.]+)\.webm$/.exec(relative(OUT, file));
  if (!match) throw new Error(`no start time in ${file}`);
  const [, path, start] = match;
  const target = join(STAGE, `${path}.gif`);
  mkdirSync(dirname(target), { recursive: true });
  let size = Infinity;
  let width = 0;
  for (const w of [960, 880, 800, 720]) {
    width = w;
    const filters =
      `fps=12,scale=${w}:-1:flags=lanczos,split[a][b];` +
      `[a]palettegen=max_colors=128:stats_mode=diff[p];` +
      `[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
    const run = spawnSync(
      FFMPEG,
      [
        "-v",
        "error",
        "-y",
        "-ss",
        start,
        "-i",
        file,
        "-vf",
        filters,
        "-loop",
        "0",
        target,
      ],
      { stdio: "inherit" },
    );
    if (run.status !== 0) throw new Error(`ffmpeg failed on ${file}`);
    size = statSync(target).size;
    if (size <= GIF_AIM) break;
  }
  if (size > GIF_MAX) failed = true;
  written.push([relative(STAGE, target), size, `${width} wide`]);
}

for (const [path, size, dims] of written)
  console.log(
    `${path.padEnd(64)} ${String(Math.round(size / 1024)).padStart(5)} KB  ${dims}`,
  );
if (failed) {
  console.error(
    `Some files are over their limit (WebP 250 KB, GIF 4 MB): nothing was written. They are in ${STAGE}.`,
  );
  process.exit(1);
}
for (const [path] of written) {
  const target = join(REPO, path);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(STAGE, path), target);
}
rmSync(STAGE, { recursive: true, force: true });

for (const path of RETIRED.filter((p) => existsSync(join(REPO, p)))) {
  unlinkSync(join(REPO, path));
  console.log(`${path.padEnd(64)} removed: retired`);
}
