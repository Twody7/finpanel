import { test, expect, type Page } from "@playwright/test";
import {
  around,
  DESKTOP,
  glide,
  keepVideo,
  open,
  settle,
  signIn,
  still,
} from "./shots";

// The README's images, in the app's dark theme (open()'s default), on the household
// `seed.py bank --no-confirm` filled in. Serial: the triage GIF sorts entries and the plan GIF
// confirms the month, which Home then shows; the welcome tour's GIF turns tours on for the demo
// person and off again, so it runs last.
test.describe.configure({ mode: "serial" });

const APP = "docs/images/app";
const README = "docs/images/readme";
// One moment for every capture of the run: relative times ("12 minutes ago") all agree.
const NOW = new Date(Date.now() + 60_000);
// The plan's Confirm button sits at the foot of its Split card: keep it in the window.
const PLAN_VIEW = { width: 1280, height: 960 };
// Wide enough for 2xl (1536px), where Google Drive and Restore sit side by side, and tall
// enough that both are in the window without scrolling.
const DRIVE_VIEW = { width: 1600, height: 1400 };
// Specs run in Node, but tsconfig.json carries no Node types: declare the one global used here.
declare const Buffer: { from(text: string): Uint8Array };

let session: Awaited<ReturnType<typeof signIn>>;
test.beforeAll(async ({ browser }) => {
  session = await signIn(browser);
});

/** The page beside the nav rail, from the top of the window down to the foot of `region`. */
async function pageDownTo(page: Page, region: string) {
  const main = await around(page, [page.getByRole("main")], 0);
  const box = await around(page, [
    page.getByRole("region", { name: region, exact: true }),
  ]);
  return { x: main.x, y: 0, width: main.width, height: box.y + box.height };
}

/** Turns the signed-in person's guided tours on or off. */
async function setTours(page: Page, off: boolean) {
  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrf_token: string };
  const res = await page.request.put("/api/v1/auth/tours", {
    data: { off },
    headers: { "X-CSRF-Token": session.csrf_token },
  });
  expect(res.ok()).toBeTruthy();
}

/** From the top of the window down to the foot of `region`, the window's whole width. */
async function downTo(page: Page, ...regions: string[]) {
  const boxes = regions.map((name) =>
    page.getByRole("region", { name, exact: true }),
  );
  const box = await around(page, boxes);
  return {
    x: 0,
    y: 0,
    width: page.viewportSize()!.width,
    height: box.y + box.height,
  };
}

test("Accounts: roles, last sync and consent expiry", async ({ browser }) => {
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1440, height: 1040 },
  });
  await page.goto("/admin/accounts");
  await expect(page.getByText("Joint everyday").first()).toBeVisible();
  await settle(page);
  await still(page, `${APP}/accounts`, await downTo(page, "Accounts"));
  await context.close();
});

test("Rules: one with an amount, one with a month shift", async ({
  browser,
}) => {
  const { context, page } = await open(browser, { session, now: NOW });
  await page.goto("/expenses/rules");
  await expect(page.getByRole("row", { name: /StreamBox/ })).toBeVisible();
  await settle(page);
  const table = page.getByRole("table");
  const box = await around(page, [table]);
  await still(page, `${APP}/rules`, {
    x: 0,
    y: 0,
    width: 1440,
    height: box.y + box.height,
  });
  await context.close();
});

test("Backups: the last and the next run, and the schedule", async ({
  browser,
}) => {
  const { context, page } = await open(browser, { session, now: NOW });
  await page.goto("/admin/backups");
  // The file is named twice once Drive is connected: in Latest backup and on Drive.
  await expect(
    page
      .getByRole("region", { name: "Latest backup", exact: true })
      .getByText(/finpanel-auto-/),
  ).toBeVisible();
  await settle(page);
  // Down to the schedule's card: Google Drive and Restore follow it, in their own shot.
  await still(
    page,
    `${APP}/backups`,
    await downTo(page, "Latest backup", "Automatic backups"),
  );
  await context.close();
});

test("Google Drive backups and restore, side by side", async ({ browser }) => {
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: DRIVE_VIEW,
  });
  await page.goto("/admin/backups");
  // seed.py connects an invented Google account and reports its backup there; nothing in
  // this capture asks Google anything.
  const drive = page.getByRole("region", { name: "Google Drive", exact: true });
  const restore = page.getByRole("region", {
    name: "Restore from a backup",
    exact: true,
  });
  await expect(drive.getByText("Connected", { exact: true })).toBeVisible();
  await expect(drive.getByText(/finpanel-auto-/)).toBeVisible();
  await expect(restore).toBeVisible();
  await settle(page);
  await still(
    page,
    `${APP}/drive-backups`,
    await around(page, [drive, restore]),
  );
  await context.close();
});

test("Import: a sheet's columns mapped to months", async ({ browser }) => {
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1440, height: 1120 },
  });
  await page.goto("/expenses/import");
  // Keyboard, so the pointer never rests on the nav rail (which opens on hover).
  await page.getByRole("button", { name: "Start import" }).press("Enter");
  const year = NOW.getUTCFullYear() - 1;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"];
  const rows: [string, number][] = [
    ["Rent", 920],
    ["Groceries", 412.35],
    ["Transport", 46.8],
    ["Electricity", 66.1],
    ["Water", 23.95],
    ["Salary", 4310],
  ];
  const csv = [
    ["Category", ...months.map((m) => `${m} ${year}`)].join(","),
    ...rows.map(([name, base]) =>
      [name, ...months.map((_, i) => (base + i * 3.17).toFixed(2))].join(","),
    ),
  ].join("\n");
  await page.getByLabel("Spreadsheet (.xlsx or .csv)").setInputFiles({
    name: "household-budget.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Next", exact: true }).click();
  const first = page.getByLabel(/^Month for column B$/);
  await expect(first).toBeVisible();
  await first.selectOption({ label: "Jan" });
  await page.getByRole("button", { name: /^Fill C–G as Feb–Jun/ }).click();
  await expect(page.getByText(/Filled 5 columns/)).toBeVisible();
  // No focus ring left on the last control used.
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  await settle(page);
  // Down to the wizard's Back / Next row, under the sheet.
  const next = page.getByRole("button", { name: "Next", exact: true });
  const box = await around(page, [next]);
  await still(page, `${APP}/import`, {
    x: 0,
    y: 0,
    width: 1440,
    height: box.y + box.height,
  });
  await context.close();
});

test("Expenses: categorise, create a rule, the entries leave, undo", async ({
  browser,
}) => {
  const rec = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1280, height: 860 },
    video: true,
  });
  const { page } = rec;
  await page.goto("/expenses");
  const grocer = page
    .getByRole("combobox", { name: /^Category for CORNER GROCER/ })
    .first();
  await expect(grocer).toBeVisible();
  await settle(page);
  const from = Date.now();
  await page.waitForTimeout(500);

  await glide(grocer);
  await glide(page.getByRole("listbox").getByRole("option", { name: /Food/ }));
  await page.waitForTimeout(400);
  await glide(page.getByRole("button", { name: "Create rule" }).last());
  const dialog = page.getByRole("dialog", { name: "New rule" });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(800);
  await glide(dialog.getByRole("button", { name: "Save rule" }));
  await expect(page.getByText(/Rule saved/)).toBeVisible();
  await page.waitForTimeout(900);
  await glide(page.getByRole("button", { name: /^Hide categorised/ }));
  await page.waitForTimeout(800);

  const cafe = page
    .getByRole("combobox", { name: /^Category for LITTLE BEAN CAFE/ })
    .first();
  await glide(cafe);
  await glide(page.getByRole("listbox").getByRole("option", { name: /Food/ }));
  await page.waitForTimeout(400);
  await glide(page.getByRole("button", { name: "Undo" }).last());
  await expect(cafe).toContainText("Choose");
  await page.waitForTimeout(1000);
  await keepVideo(rec, `${APP}/expenses-triage`, from);
});

test("Monthly plan: confirm, and the checklist ticks off what arrived", async ({
  browser,
}) => {
  const rec = await open(browser, {
    session,
    now: NOW,
    viewport: PLAN_VIEW,
    video: true,
  });
  const { page } = rec;
  await page.goto("/plan");
  const confirm = page.getByRole("button", { name: "Confirm plan" });
  await expect(confirm).toBeVisible();
  await settle(page);
  // The pointer starts a short way from Confirm, not where settle() parked it at the top.
  const start = await confirm.boundingBox();
  if (start) await page.mouse.move(start.x - 140, start.y - 90, { steps: 1 });
  const from = Date.now();
  await page.waitForTimeout(2600);
  await glide(confirm);
  const checklist = page.getByRole("region", { name: "Transfer checklist" });
  await expect(checklist.getByText("1 of 3 done")).toBeVisible();
  await page.waitForTimeout(1800);
  const matched = checklist.getByText("Matched", { exact: true });
  const box = await matched.boundingBox();
  if (box)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
      steps: 14,
    });
  await page.waitForTimeout(3400);
  await keepVideo(rec, `${APP}/monthly-plan`, from);
});

test("Home", async ({ browser }) => {
  // Tall enough for every card: the Dashboard's own image goes down to Spending by category.
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: { width: DESKTOP.width, height: 1560 },
  });
  await page.goto("/");
  await expect(page.getByText("Everyday money")).toBeVisible();
  await settle(page);
  await still(
    page,
    `${APP}/home`,
    await pageDownTo(page, "Spending by category"),
  );
  // The hero: the whole window, nav rail included, ending under the 12-month chart and the
  // trackers beside it (a window, not a clip, so the rail ends there too).
  const charts = await around(page, [
    page.getByRole("region", { name: "Last 12 months", exact: true }),
  ]);
  await page.setViewportSize({
    width: DESKTOP.width,
    height: Math.round(charts.y + charts.height),
  });
  await settle(page);
  await still(page, `${README}/hero-home`);
  await context.close();
});

test("Investments: the figures, the split and the holdings", async ({
  browser,
}) => {
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1440, height: 1320 },
  });
  await page.goto("/investments");
  await expect(page.getByText("By sector", { exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /NWGE/ })).toBeVisible();
  await settle(page);
  await still(page, `${APP}/investments`, await pageDownTo(page, "Holdings"));
  await context.close();
});

test("Net worth: Total and Liquid, history, split, assets and debts", async ({
  browser,
}) => {
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1440, height: 940 },
  });
  await page.goto("/net-worth");
  await expect(page.getByText("Family car")).toBeVisible();
  await settle(page);
  await still(
    page,
    `${APP}/net-worth`,
    await pageDownTo(page, "Assets and debts"),
  );
  await context.close();
});

test("Utilities: a year of electricity, used, paid and per unit", async ({
  browser,
}) => {
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1440, height: 1100 },
  });
  await page.goto("/utilities");
  await expect(
    page.getByRole("region", { name: "By month", exact: true }),
  ).toBeVisible();
  await settle(page);
  await still(page, `${APP}/utilities`, await pageDownTo(page, "By month"));
  await context.close();
});

test("A tracker followed by its total so far", async ({ browser }) => {
  const { context, page } = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1440, height: 1240 },
  });
  // The Trackers entry opens the first tracker.
  await page.goto("/trackers");
  await expect(
    page.getByRole("heading", { name: "Garden studio build" }),
  ).toBeVisible();
  await expect(page.getByText(/BRIGHTLINE GLAZING - SKYLIGHT/)).toBeVisible();
  await settle(page);
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  await still(page, `${APP}/tracker`, await pageDownTo(page, "Entries"));
  await context.close();
});

test("Welcome tour: its first steps", async ({ browser }) => {
  const rec = await open(browser, {
    session,
    now: NOW,
    viewport: { width: 1280, height: 800 },
    video: true,
  });
  const { page } = rec;
  await page.goto("/");
  await expect(page.getByText("Everyday money")).toBeVisible();
  // The demo person has tours off (seed.py): on for this capture only.
  await setTours(page, false);
  try {
    await page.reload();
    const card = page.getByRole("dialog", { name: "Welcome tour" });
    await expect(card.getByRole("button", { name: "Start" })).toBeVisible();
    await settle(page);
    const from = Date.now();
    await page.waitForTimeout(1600);
    // Start opens the first step: the Dashboard's entry in the rail.
    await glide(card.getByRole("button", { name: "Start" }));
    await expect(
      card.getByRole("heading", { name: "Dashboard" }),
    ).toBeVisible();
    for (const next of [
      "Expenses",
      "Monthly plan",
      "Investments",
      "Net worth",
    ]) {
      await page.waitForTimeout(1700);
      await glide(card.getByRole("button", { name: "Next" }));
      await expect(card.getByRole("heading", { name: next })).toBeVisible();
    }
    await page.waitForTimeout(2000);
    await setTours(page, true);
    await keepVideo(rec, `${APP}/welcome-tour`, from);
  } catch (e) {
    // Off again, so no later run of the demo meets an overlay.
    await setTours(page, true).catch(() => undefined);
    throw e;
  }
});
