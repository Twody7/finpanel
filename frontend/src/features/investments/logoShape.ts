/**
 * What a stored logo looks like, worked out once per session in the browser, so the circle
 * can show it cleanly (charts UX spec §1). The files come in two shapes:
 * - **full**: a square or a disc that fills its box (a coin, a brand on its own square). It
 *   fills the circle, with no plate behind it to show through its anti-aliased rim.
 * - **mark**: a glyph or a wordmark on a transparent ground. It sits on a plate, padded, so
 *   nothing touches the circle's edge.
 * `light` says the logo is mostly white: a full one then needs a hairline in the light theme
 * (a white disc on a white card), and a mark needs a dark plate.
 */
export type LogoShape = {
  kind: "full" | "mark";
  light: boolean;
  /** The image to show: a 128px PNG trimmed to the logo, or the stored file as it is. */
  src: string;
};

export type Box = { x: number; y: number; w: number; h: number };

/** A pixel counts as part of the logo above this alpha. */
const SEEN = 16;
/** A pixel counts as opaque above this alpha. */
const OPAQUE = 200;

/** The smallest box holding every pixel of the logo (alpha above 16), or null if none. */
export function opaqueBox(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Box | null {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! <= SEEN) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  if (right < 0) return null;
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** An sRGB channel (0–255) in linear light, for relative luminance. */
const linear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/**
 * Whether the logo fills its box (`full`) or is a mark on a transparent ground, and whether
 * it is mostly white, from its RGBA pixels:
 * - full: the box is near square (aspect within 1.15), and at least 97% of the pixels inside
 *   a circle of radius 0.46 × the box's shorter side, centred on it, are opaque;
 * - light: the opaque pixels' mean relative luminance is above 0.8.
 * Null when the image has no visible pixel.
 */
export function classify(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): { kind: "full" | "mark"; light: boolean; box: Box } | null {
  const box = opaqueBox(data, width, height);
  if (!box) return null;
  const aspect = Math.max(box.w, box.h) / Math.min(box.w, box.h);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const r = 0.46 * Math.min(box.w, box.h);
  let inside = 0;
  let filled = 0;
  let opaque = 0;
  let luminance = 0;
  for (let y = box.y; y < box.y + box.h; y++)
    for (let x = box.x; x < box.x + box.w; x++) {
      const i = (y * width + x) * 4;
      const alpha = data[i + 3]!;
      if (alpha > OPAQUE) {
        opaque++;
        luminance +=
          0.2126 * linear(data[i]!) +
          0.7152 * linear(data[i + 1]!) +
          0.0722 * linear(data[i + 2]!);
      }
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy > r * r) continue;
      inside++;
      if (alpha > OPAQUE) filled++;
    }
  const full = aspect <= 1.15 && inside > 0 && filled / inside >= 0.97;
  const light = opaque > 0 && luminance / opaque > 0.8;
  return { kind: full ? "full" : "mark", light, box };
}

/** The canvas the logo is read on, and the image it is redrawn as. */
const PROBE = 64;
const OUT = 128;
/** What a full logo loses on each side: a coin's own rim. */
const TRIM = 0.03;

const shapes = new Map<string, LogoShape>();
const pending = new Map<string, Promise<LogoShape>>();

/** A logo already worked out this session, so a badge shown again never flickers. */
export const cachedLogoShape = (url: string): LogoShape | undefined =>
  shapes.get(url);

/** The stored file as a mark: always legible. */
const asStored = (url: string): LogoShape => ({
  kind: "mark",
  light: false,
  src: url,
});

/**
 * Works out a logo's shape, once per URL per session. Never rejects. One that couldn't be
 * worked out is the stored file as a mark, and isn't kept: the next badge tries again.
 */
export function loadLogoShape(url: string): Promise<LogoShape> {
  const known = shapes.get(url);
  if (known) return Promise.resolve(known);
  let loading = pending.get(url);
  if (!loading) {
    loading = analyse(url).then((shape) => {
      pending.delete(url);
      if (!shape) return asStored(url);
      shapes.set(url, shape);
      return shape;
    });
    pending.set(url, loading);
  }
  return loading;
}

/**
 * Decodes the served file (same origin, so the canvas stays readable), classifies it on a
 * 64px canvas, and redraws it at 128px from the natural-size image: a full logo cropped to
 * its box less 3% a side and filling the square, a mark contained and centred in it. Where
 * the browser can't decode or read it, or it shows nothing, null. Never rejects.
 */
export async function analyse(url: string): Promise<LogoShape | null> {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: nw, naturalHeight: nh } = image;
    if (!nw || !nh) return null;

    // Read at 64px, keeping the aspect: `scale` maps the probe back to the file's pixels.
    const scale = PROBE / Math.max(nw, nh);
    const probe = document.createElement("canvas");
    probe.width = Math.max(1, Math.round(nw * scale));
    probe.height = Math.max(1, Math.round(nh * scale));
    const read = probe.getContext("2d", { willReadFrequently: true });
    if (!read) return null;
    read.drawImage(image, 0, 0, probe.width, probe.height);
    const found = classify(
      read.getImageData(0, 0, probe.width, probe.height).data,
      probe.width,
      probe.height,
    );
    if (!found) return null;

    const sx = nw / probe.width;
    const sy = nh / probe.height;
    const box = {
      x: found.box.x * sx,
      y: found.box.y * sy,
      w: found.box.w * sx,
      h: found.box.h * sy,
    };
    const out = document.createElement("canvas");
    out.width = OUT;
    out.height = OUT;
    const draw = out.getContext("2d");
    if (!draw) return null;
    draw.imageSmoothingEnabled = true;
    draw.imageSmoothingQuality = "high";
    if (found.kind === "full") {
      // The box's centred square, less 3% a side, fills the circle.
      const side = Math.min(box.w, box.h) * (1 - 2 * TRIM);
      draw.drawImage(
        image,
        box.x + (box.w - side) / 2,
        box.y + (box.h - side) / 2,
        side,
        side,
        0,
        0,
        OUT,
        OUT,
      );
    } else {
      const fit = OUT / Math.max(box.w, box.h);
      const w = box.w * fit;
      const h = box.h * fit;
      draw.drawImage(
        image,
        box.x,
        box.y,
        box.w,
        box.h,
        (OUT - w) / 2,
        (OUT - h) / 2,
        w,
        h,
      );
    }
    return {
      kind: found.kind,
      light: found.light,
      src: out.toDataURL("image/png"),
    };
  } catch {
    return null;
  }
}
