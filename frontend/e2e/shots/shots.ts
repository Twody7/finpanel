import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { TOTP } from "otpauth";

// Helpers for the `make screenshots` captures (playwright.shots.config.ts). Every file goes to
// e2e/shots/.out/ under the path it will have in the repository, as PNG or WebM:
// e2e/shots/encode.mjs turns those into the committed WebP and GIF files (paths are relative
// to frontend/, where scripts/screenshots.sh runs Playwright).
const OUT = "e2e/shots/.out";

// scripts/demo/seed.py signs the demo household up with these, on a throwaway stack.
const USER = "demo";
const PASSWORD = "Demo-household-2026!";

export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };

export type Theme = "light" | "dark";
type Session = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** The code of the next 30-second window, from the secret seed.py's `setup` printed
 * (scripts/screenshots.sh exports it; playwright.shots.config.ts hands it over as the project's
 * metadata). finpanel never takes a window twice, and each sign-in of a run waits for a window
 * of its own. */
async function freshCode(): Promise<string> {
  const { totpSecret } = test.info().project.metadata as {
    totpSecret?: string;
  };
  if (!totpSecret)
    throw new Error("DEMO_TOTP_SECRET is unset: run make screenshots");
  await new Promise((r) => setTimeout(r, 30_000 - (Date.now() % 30_000) + 500));
  return new TOTP({ secret: totpSecret, digits: 6, period: 30 }).generate();
}

/** Signs in once; each capture's own context starts from the saved session. */
export async function signIn(browser: Browser): Promise<Session> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel(/^username/i).fill(USER);
  await page.getByLabel(/^password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.getByLabel(/authentication code/i).fill(await freshCode());
  await page.getByRole("button", { name: /verify/i }).click();
  await expect(page).toHaveURL(/\/$/);
  const state = await context.storageState();
  await context.close();
  return state;
}

type ContextOptions = {
  session: Session;
  /** The app's own theme (its stored choice and the browser's colour scheme). The README
   * shows finpanel dark, so dark unless a capture asks for light. */
  theme?: Theme;
  viewport?: { width: number; height: number };
  phone?: boolean;
  /** Pins the page's clock, so "12 minutes ago" reads the same in every capture of a run. */
  now?: Date;
  /** Records a video (for a GIF) at the viewport's size. */
  video?: boolean;
  /** localStorage entries to start with. */
  storage?: Record<string, string>;
};

export async function open(browser: Browser, o: ContextOptions) {
  const theme = o.theme ?? "dark";
  const viewport = o.viewport ?? (o.phone ? PHONE : DESKTOP);
  const context = await browser.newContext({
    storageState: o.session,
    viewport,
    // 2x, as the docs ask; encode.mjs brings anything wider than 1600px down to 1600.
    deviceScaleFactor: o.video ? 1 : 2,
    isMobile: !!o.phone,
    hasTouch: !!o.phone,
    colorScheme: theme,
    locale: "en-GB",
    // Never the capturing machine's own time zone.
    timezoneId: "UTC",
    // The overlays below (outline, marker, pointer) are injected by the capture.
    bypassCSP: true,
    reducedMotion: o.video ? "no-preference" : "reduce",
    ...(o.video
      ? { recordVideo: { dir: `${OUT}/video`, size: viewport } }
      : {}),
  });
  if (o.now) await context.clock.setFixedTime(o.now);
  await context.addInitScript(
    ({ theme, storage }) => {
      localStorage.setItem("theme", theme);
      for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
    },
    { theme, storage: o.storage ?? {} },
  );
  if (o.video) await context.addInitScript(pointer);
  const page = await context.newPage();
  return { context, page, startedAt: Date.now() };
}

/** Waits until the page has its data and nothing is loading, and parks the mouse. */
export async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".animate-pulse, .animate-spin")).toHaveCount(0);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  // Off the nav rail (which opens on hover) and off any control.
  const size = page.viewportSize()!;
  await page.mouse.move(size.width / 2, 2);
  await page.waitForTimeout(400);
}

type Box = { x: number; y: number; width: number; height: number };

/** The union of these elements' boxes, grown by `pad` and kept inside the viewport. */
export async function around(page: Page, targets: Locator[], pad = 24) {
  const boxes: Box[] = [];
  for (const t of targets) {
    const b = await t.boundingBox();
    if (!b) throw new Error(`not on screen: ${t}`);
    boxes.push(b);
  }
  const size = page.viewportSize()!;
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const right = Math.min(
    size.width,
    Math.max(...boxes.map((b) => b.x + b.width)) + pad,
  );
  const bottom = Math.min(
    size.height,
    Math.max(...boxes.map((b) => b.y + b.height)) + pad,
  );
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * The window from the top, ending under the last card that fits whole (cards are the
 * `rounded-lg border bg-surface` boxes, never nested), so no sliver of the next card shows at
 * the foot. The whole window when nothing is cut.
 */
export async function aboveTheFold(page: Page, pad = 24) {
  const size = page.viewportSize()!;
  const height = await page.evaluate((pad) => {
    const vh = window.innerHeight;
    const cards = [
      ...document.querySelectorAll("main .rounded-lg.border.bg-surface"),
    ]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.height > 0);
    const cut = cards.filter((r) => r.top < vh && r.bottom > vh);
    if (!cut.length) return vh;
    const top = Math.min(...cut.map((r) => r.top));
    const whole = cards.filter((r) => r.bottom <= top).map((r) => r.bottom);
    return whole.length ? Math.min(vh, Math.max(...whole) + pad) : vh;
  }, pad);
  return { x: 0, y: 0, width: size.width, height: Math.round(height) };
}

/**
 * Bakes the docs' annotation into the page: a 3px brand-primary outline around the target and,
 * with `n`, a numbered marker matching the step's "Do this" item.
 */
export async function outline(target: Locator, n?: number) {
  const box = await target.boundingBox();
  if (!box) throw new Error(`not on screen: ${target}`);
  await target.page().evaluate(
    ({ box, n }) => {
      const gap = 5;
      const ring = document.createElement("div");
      ring.dataset.shot = "outline";
      Object.assign(ring.style, {
        position: "fixed",
        left: `${box.x - gap - 3}px`,
        top: `${box.y - gap - 3}px`,
        width: `${box.width + 2 * gap + 6}px`,
        height: `${box.height + 2 * gap + 6}px`,
        border: "3px solid rgb(var(--primary))",
        borderRadius: "12px",
        pointerEvents: "none",
        zIndex: "2147483646",
      });
      document.body.append(ring);
      if (n === undefined) return;
      const marker = document.createElement("div");
      marker.textContent = String(n);
      Object.assign(marker.style, {
        position: "fixed",
        left: `${box.x - gap - 3 - 13}px`,
        top: `${box.y - gap - 3 - 13}px`,
        width: "26px",
        height: "26px",
        borderRadius: "9999px",
        background: "rgb(var(--primary))",
        color: "rgb(var(--on-primary))",
        font: "600 14px/26px Inter Variable, Inter, sans-serif",
        textAlign: "center",
        pointerEvents: "none",
        zIndex: "2147483647",
      });
      document.body.append(marker);
    },
    { box, n },
  );
}

/** A still, as `<repo path>` without its extension (encode.mjs adds .webp). */
export async function still(
  page: Page,
  repoPath: string,
  clip?: { x: number; y: number; width: number; height: number },
) {
  await page.screenshot({
    path: `${OUT}/${repoPath}.png`,
    clip,
    animations: "disabled",
    caret: "hide",
  });
}

/**
 * Closes a recording context and keeps its video as `<repo path>`, minus the loading before
 * `from` (a Date.now() reading). encode.mjs reads the start from the name and makes the GIF.
 */
export async function keepVideo(
  rec: { context: BrowserContext; page: Page; startedAt: number },
  repoPath: string,
  from: number,
) {
  const video = rec.page.video()!;
  await rec.context.close();
  const start = Math.max(0, (from - rec.startedAt) / 1000).toFixed(2);
  await video.saveAs(`${OUT}/${repoPath}@${start}.webm`);
  await video.delete();
}

/** Moves the mouse to the middle of `target` at a pace a viewer can follow, then clicks. */
export async function glide(target: Locator) {
  const page = target.page();
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  const box = await target.boundingBox();
  if (!box) throw new Error(`not on screen: ${target}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 12,
  });
  await page.waitForTimeout(200);
  await target.click();
}

/**
 * A recording shows no mouse pointer: this draws one where the mouse is, so a viewer sees what
 * is clicked. Runs in the page (as an init script).
 */
function pointer() {
  const draw = () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 22");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "27");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M1 1 L1 17 L5.5 13 L8.5 20 L11 19 L8 12 L14 12 Z");
    path.setAttribute("fill", "#111");
    path.setAttribute("stroke", "#fff");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    Object.assign(svg.style, {
      position: "fixed",
      left: "-40px",
      top: "-40px",
      pointerEvents: "none",
      zIndex: "2147483647",
      transition: "transform 80ms",
    });
    document.documentElement.append(svg);
    window.addEventListener(
      "mousemove",
      (e) => {
        svg.style.left = `${e.clientX - 1}px`;
        svg.style.top = `${e.clientY - 1}px`;
      },
      true,
    );
    window.addEventListener(
      "mousedown",
      () => (svg.style.transform = "scale(0.85)"),
      true,
    );
    window.addEventListener(
      "mouseup",
      () => (svg.style.transform = "scale(1)"),
      true,
    );
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", draw);
  else draw();
}
