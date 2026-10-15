import { test, expect, type Page } from "@playwright/test";
import { around, open, outline, settle, signIn, still } from "./shots";

// Enable Banking's setup, on the household `seed.py setup` made: no bank connected yet, as
// when someone follows the guide.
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

test("the guide docked beside the card at step 5", async ({ browser }) => {
  const { context, page } = await open(browser, {
    session,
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
  await still(page, `${APP}/eb-guide-docked`);
  await context.close();
});

test("the Accounts tab with Connect a bank outlined", async ({ browser }) => {
  // The in-app guide's own image (and the docs' guide's): light, as it always was.
  const { context, page } = await open(browser, { session, theme: "light" });
  // Connect a bank shows once an Application ID is saved. Saving one may test it, and a real
  // test would ask Enable Banking about an application this demo can't have: answered here.
  await page.route("**/api/v1/settings/probe/enable_banking", (route) =>
    route.fulfill({
      json: { status: "ok", detail: "Connected", reason: null },
    }),
  );
  await integrations(page);
  await card(page).getByLabel("Application ID").fill(APP_ID);
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/v1/settings/enable_banking.app_id") &&
        r.request().method() === "PUT" &&
        r.ok(),
    ),
    card(page).getByRole("button", { name: "Save", exact: true }).click(),
  ]);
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
