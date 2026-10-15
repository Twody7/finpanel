// `make screenshots`, last step: turns what the shots specs wrote to e2e/shots/.out/ into the
// committed files. Each file's path under .out/ is its path in the repository.
// - <path>.png -> <path>.webp: encoded by Chromium's own WebP encoder (canvas), so neither
//   sharp nor libwebp is needed. At most 1600px wide, and at most 250 KB (the guide's manifest
//   test holds the guide's to that): the quality steps down until it fits. A canvas writes no
//   metadata, so nothing about the capturing machine travels with the image.
// - <path>@<start>.webm -> <path>.gif: ffmpeg, from <start> seconds in (the specs name the
//   moment the page was ready), 12 fps, one palette for the clip, at most 4 MB.
// Prints what it wrote, and exits non-zero when a file can't be brought under its limit.
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, ".out");
const REPO = join(here, "..", "..", "..");
const MAX_WIDTH = 1600;
const WEBP_MAX = 250 * 1024;
const GIF_MAX = 4 * 1024 * 1024;
const FFMPEG = process.env.FFMPEG ?? "ffmpeg";

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "video" ? [] : walk(p);
    return [p];
  });
}

const files = walk(OUT);
const written = [];
let failed = false;

const browser = await chromium.launch();
const page = await browser.newPage();
for (const file of files.filter((f) => f.endsWith(".png"))) {
  const target = join(REPO, relative(OUT, file)).replace(/\.png$/, ".webp");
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
  written.push([target, out.size, `${out.width}x${out.height}`]);
}
await browser.close();

for (const file of files.filter((f) => f.endsWith(".webm"))) {
  const match = /^(.*)@([\d.]+)\.webm$/.exec(relative(OUT, file));
  if (!match) throw new Error(`no start time in ${file}`);
  const [, path, start] = match;
  const target = join(REPO, `${path}.gif`);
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
    if (size <= GIF_MAX) break;
  }
  if (size > GIF_MAX) failed = true;
  written.push([target, size, `${width} wide`]);
}

for (const [target, size, dims] of written)
  console.log(
    `${relative(REPO, target).padEnd(64)} ${String(Math.round(size / 1024)).padStart(5)} KB  ${dims}`,
  );
if (failed) {
  console.error("Some files are over their limit (WebP 250 KB, GIF 4 MB).");
  process.exit(1);
}
