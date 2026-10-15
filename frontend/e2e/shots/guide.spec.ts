import { test, expect, type Page } from "@playwright/test";
import {
  around,
  open,
  outline,
  settle,
  signIn,
  still,
  type Theme,
} from "./shots";

// Enable Banking's setup, on the household `seed.py setup` made: no bank connected yet, as
// when someone follows the guide. Serial: the key pair and the Application ID made here stay.
test.describe.configure({ mode: "serial" });

const APP = "docs/images/app";
const GUIDE = "frontend/public/guide/enable-banking";
// The guide's progress in this browser (useEbGuideProgress.ts).
const PROGRESS = "finpanel.guide.enable-banking.v1";
// Invented: shaped like Enable Banking's IDs, and starting as the docs' placeholder does.
const APP_ID = "0f8e2c1a-5d3b-4e7f-9a61-2c4b8d0e7f35";

const progress = (current: string, ticked: string[]) => ({
  [PROGRESS]: JSON.stringify({ env: "production", ticked, current }),
});

let session: Awaited<ReturnType<typeof signIn>>;
test.beforeAll(async ({ browser }) => {
  session = await signIn(browser);
});

const card = (page: Page) =>
  page.getByRole("region", { name: "Enable Banking", exact: true });

async function integrations(page: Page) {
  await page.goto("/admin/integrations");
  await expect(card(page)).toBeVisible();
  await settle(page);
}

/** From the top of the page to the card's foot: where it sits in Admin, and the card. */
async function cardClip(page: Page) {
  const box = await around(page, [card(page)]);
  return { x: 0, y: 0, width: box.x + box.width, height: box.y + box.height };
}

test("the Enable Banking card in Admin, Integrations", async ({ browser }) => {
  const { context, page } = await open(browser, { session });
  await integrations(page);
  await still(page, `${APP}/eb-card`, await cardClip(page));
  await context.close();
});

for (const theme of ["light", "dark"] as Theme[]) {
  test(`the guide docked beside the card at step 5 (${theme})`, async ({
    browser,
  }) => {
    const { context, page } = await open(browser, {
      session,
      theme,
      storage: progress("details", ["policies", "start", "key"]),
    });
    await integrations(page);
    await page
      .getByRole("button", { name: "Set up Enable Banking: step by step" })
      .click();
    const guide = page.getByRole("complementary", {
      name: "Set up Enable Banking",
    });
    const step = guide.getByRole("heading", {
      name: "Fill in your application's details",
    });
    await expect(step).toBeVisible();
    // The step's own content at the top of the panel: the table of boxes to fill in.
    await step.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await settle(page);
    await still(
      page,
      `${APP}/eb-guide-docked${theme === "dark" ? "-dark" : ""}`,
    );
    await context.close();
  });
}

test("the guide on a phone, at the certificate to copy", async ({
  browser,
}) => {
  const { context, page } = await open(browser, {
    session,
    phone: true,
    storage: progress("certificate", ["policies", "start", "key", "details"]),
  });
  await integrations(page);
  await page
    .getByRole("button", { name: "Set up Enable Banking: step by step" })
    .click();
  const guide = page.getByRole("dialog", { name: "Set up Enable Banking" });
  await guide.getByRole("button", { name: "Generate key pair" }).click();
  const copy = guide.getByRole("button", { name: /^Copy/ });
  await expect(copy).toBeVisible();
  // The certificate and its Copy button at the foot of the sheet, under the steps to do.
  await copy.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await settle(page);
  await still(page, `${APP}/eb-guide-phone`);
  await context.close();
});

test("the Application ID saved and Test connection reporting Connected", async ({
  browser,
}) => {
  const { context, page } = await open(browser, {
    session,
    storage: progress("appId", [
      "policies",
      "start",
      "key",
      "details",
      "certificate",
    ]),
  });
  // A real test would ask Enable Banking about an application this demo can't have: the
  // answer it gives when the ID and the certificate belong together is played instead.
  await page.route("**/api/v1/settings/probe/enable_banking", (route) =>
    route.fulfill({
      json: { status: "ok", detail: "Connected", reason: null },
    }),
  );
  await integrations(page);
  await card(page).getByLabel("Application ID").fill(APP_ID);
  await card(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    card(page)
      .getByText(/Connected/)
      .first(),
  ).toBeVisible();
  await card(page).getByRole("button", { name: "Test connection" }).click();
  await expect(card(page).getByText(/^Connected\. /)).toBeVisible();
  await settle(page);
  await still(page, `${APP}/eb-connected`, await cardClip(page));
  await context.close();
});

test("the Accounts tab with Connect a bank outlined", async ({ browser }) => {
  const { context, page } = await open(browser, { session });
  await page.goto("/admin/accounts");
  const connect = page.getByRole("button", { name: "Connect a bank" }).first();
  await expect(connect).toBeVisible();
  await settle(page);
  await outline(connect, 1);
  // Just the empty Accounts tab's message and its two buttons: the guide's panel is about
  // 36rem wide, and a whole window shrunk to that would be unreadable.
  const empty = page.getByRole("heading", { name: "No active accounts yet" });
  const why = page.getByText(/^Connect a bank to sync balances/);
  const add = page.getByRole("button", { name: "Add manually" }).first();
  const box = await around(page, [empty, why, add, connect], 40);
  // And the bank icon above the heading (decorative, so no role to find it by).
  await still(page, `${GUIDE}/app-accounts-connect`, {
    ...box,
    y: box.y - 48,
    height: box.height + 48,
  });
  await context.close();
});
