import { test, expect, type Page } from "@playwright/test";

// Drives the Investments page against the real stack: a buy recorded through Record a buy,
// the line it makes, then a delete from History and its Undo.
//
// Nothing here depends on a price source. The search's answer comes from outside finpanel
// (Yahoo, CoinGecko), so the spec answers it with an invented listing that has no source ids
// at all: from there on everything is the real stack, which adds the instrument, finds no
// price for it (it never asks anyone) and shows it as never priced.
//
// It runs last (project "investments" in playwright.config.ts), in serial, on its own
// invented broker account: each step builds on the one before.
test.describe.configure({ mode: "serial" });
// finpanel's days run on UTC: the form's default day is the browser's, so the browser keeps
// UTC too and the buy never lands on a day the server hasn't reached yet.
test.use({ timezoneId: "UTC" });

const BROKER = "E2E Broker";
const NAME = "E2E Example Holding";
const SYMBOL = "E2EX";
const EXCHANGE = "E2E Market";

const LISTING = {
  kind: "stock",
  name: NAME,
  symbol: SYMBOL,
  exchange: EXCHANGE,
  currency: "EUR",
  isin: null,
  yahoo_symbol: null,
  av_symbol: null,
  coingecko_id: null,
};

const line = (page: Page) => page.getByRole("row", { name: new RegExp(NAME) });

test("adds a broker account to hold the buy", async ({ page }) => {
  await page.goto("/admin/accounts");
  await page.getByRole("button", { name: /add manually/i }).click();
  const dialog = page.getByRole("dialog", { name: /add a manual account/i });
  await dialog.getByLabel(/^name$/i).fill(BROKER);
  await dialog
    .getByLabel(/^type$/i)
    .selectOption({ label: "Cash at a broker" });
  await dialog.getByLabel(/^currency$/i).selectOption({ value: "EUR" });
  await dialog.getByLabel(/^opening balance$/i).fill("1000.00");
  await dialog.getByRole("button", { name: /^add account$/i }).click();
  await expect(dialog).not.toBeVisible();
});

test("records a buy of a listing with no price, and shows it as not counted", async ({
  page,
}) => {
  await page.route("**/api/v1/investments/search?**", (route) =>
    route.fulfill({ json: [LISTING] }),
  );
  await page.goto("/investments");
  await expect(
    page.getByRole("heading", { level: 1, name: "Investments" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Record a buy" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Record a buy" });
  await dialog
    .getByRole("combobox", { name: "What did you buy?" })
    .fill("e2ex");
  // Picking it adds the instrument on the real stack, which tries (and skips) a price.
  const added = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/v1\/investments\/instruments$/.test(r.url()),
  );
  await dialog.getByRole("option", { name: new RegExp(NAME) }).click();
  expect((await added).ok()).toBe(true);

  await dialog
    .getByLabel("Bought at")
    .selectOption({ label: `${BROKER} · EUR` });
  await dialog.getByLabel("Units").fill("2");
  const recorded = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/v1\/investments\/entries$/.test(r.url()),
  );
  await dialog.getByRole("button", { name: "Save" }).click();
  expect((await recorded).ok()).toBe(true);
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByText(new RegExp(`^Saved: bought 2 ${SYMBOL} on `)),
  ).toBeVisible();

  // The line: its units, and no price yet, so it isn't counted, with when it's tried next.
  await expect(line(page)).toBeVisible();
  await expect(line(page)).toContainText("2");
  await expect(line(page)).toContainText("No price yet");
  await expect(line(page)).toContainText("Not counted");
  await expect(
    page.getByText(
      new RegExp(
        `^No price for ${SYMBOL} on ${EXCHANGE} yet\\. finpanel will try again`,
      ),
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Choose another market" }),
  ).toBeVisible();
});

test("Home shows the investments figure, linking to the page", async ({
  page,
}) => {
  await page.goto("/");
  const band = page.getByRole("region", { name: /this month at a glance/i });
  const link = band.getByRole("link", { name: "Investments", exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/investments");
});

test("History deletes the buy, and Undo puts it back", async ({ page }) => {
  await page.goto("/investments");
  await line(page)
    .getByRole("button", { name: `More for ${NAME} · ${SYMBOL}` })
    .click();
  await page.getByRole("menuitem", { name: "History" }).click();
  const dialog = page.getByRole("dialog", { name: `History of ${SYMBOL}` });
  await expect(dialog.getByRole("listitem")).toHaveCount(1);

  const deleted = page.waitForResponse(
    (r) =>
      r.request().method() === "DELETE" &&
      /\/api\/v1\/investments\/entries\//.test(r.url()),
  );
  await dialog
    .getByRole("button", {
      name: new RegExp(`^Delete: bought 2 on .+ at ${BROKER}$`),
    })
    .click();
  expect((await deleted).ok()).toBe(true);
  await expect(
    page.getByText(new RegExp(`^Deleted: bought 2 ${SYMBOL} on `)),
  ).toBeVisible();
  await expect(dialog.getByText("No entries left")).toBeVisible();

  const restored = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/v1\/investments\/entries\/restore$/.test(r.url()),
  );
  await page.getByRole("button", { name: "Undo" }).click();
  expect((await restored).ok()).toBe(true);
  await expect(dialog.getByRole("listitem")).toHaveCount(1);

  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).not.toBeVisible();
  await expect(line(page)).toContainText("No price yet");
});
