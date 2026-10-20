import { test, expect, type Page } from "@playwright/test";
import {
  aboveTheFold,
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
// confirms the month, which Home then shows.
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
  const { context, page } = await open(browser, { session, now: NOW });
  await page.goto("/");
  await expect(page.getByText("Everyday money")).toBeVisible();
  await settle(page);
  // A window that ends under the last whole card, so the nav rail ends there too (a clip
  // would cut its foot instead of the next card).
  const fold = await aboveTheFold(page);
  if (fold.height < DESKTOP.height) {
    await page.setViewportSize({ width: DESKTOP.width, height: fold.height });
    await settle(page);
  }
  await still(page, `${README}/hero-home`);
  // The KPI band and the charts under it, without the nav rail.
  const main = await around(page, [page.getByRole("main")], 0);
  const charts = await around(page, [
    page.getByRole("region", {
      name: "Spending and income: last 12 months",
    }),
  ]);
  await still(page, `${APP}/home`, {
    x: main.x,
    y: 0,
    width: main.width,
    height: charts.y + charts.height,
  });
  await context.close();
});
