import { test, expect, type Page } from "@playwright/test";

// Drives the Investments page against the real stack: a buy recorded through Trade,
// the line it makes, then a delete from History and its Undo. Then children's savings:
// switched on, a child added, a buy split with them, and their units only on their page.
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

const CHILD = "E2E Child";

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

  await page.getByRole("button", { name: "Trade" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Trade" });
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
  await expect(page.getByText(/^No price yet\. Next try /)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Change market" }),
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

test("switches children's savings on and adds a child", async ({ page }) => {
  await page.goto("/admin");
  const card = page.getByRole("region", { name: "Children's savings" });
  const toggle = card.getByRole("switch", { name: "Children's savings" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(card.getByText("No children yet.")).toBeVisible();
  await card.getByLabel("Add a child").fill(CHILD);
  await card.getByRole("button", { name: "Add" }).click();
  await expect(card.getByText(CHILD, { exact: true })).toBeVisible();
  await expect(card.getByText("Nothing yet")).toBeVisible();
  // The menu gains Child without a reload.
  await expect(page.getByRole("link", { name: /^Child(ren)?$/ })).toBeVisible();
});

test("records a buy split with the child", async ({ page }) => {
  await page.goto("/investments");
  await line(page)
    .getByRole("button", { name: `Buy ${NAME} · ${SYMBOL}` })
    .click();
  const dialog = page.getByRole("dialog", { name: `Buy ${SYMBOL}` });
  await dialog.getByLabel("Units").fill("3");
  await dialog.getByLabel(`For ${CHILD}`).fill("1");
  await expect(dialog.getByText(`1 for ${CHILD}`)).toBeVisible();
  const recorded = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/v1\/investments\/entries$/.test(r.url()),
  );
  await dialog.getByRole("button", { name: "Save" }).click();
  const response = await recorded;
  expect(response.ok()).toBe(true);
  // One entry for the household's 2, one for the child's 1.
  expect(
    ((await response.json()) as { entries: unknown[] }).entries,
  ).toHaveLength(2);
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByText(
      new RegExp(`^Saved: bought 3 ${SYMBOL} on .+ · 1 for ${CHILD}\\.$`),
    ),
  ).toBeVisible();
});

test("shows the child's units only on the child's page", async ({ page }) => {
  // The household holds the 2 it had and the 2 it kept: never the child's 1.
  await page.goto("/investments");
  await expect(line(page).getByText("4", { exact: true })).toBeVisible();
  await expect(line(page).getByText("5", { exact: true })).toHaveCount(0);

  await page.getByRole("link", { name: /^Child(ren)?$/ }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: CHILD }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/children\/[0-9a-f-]+$/);
  await expect(line(page)).toBeVisible();
  await expect(line(page).getByText("1", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Accounts in their name" }),
  ).toContainText("None yet");
  // The buy shared with the child shows in their recent activity, as the child's 1.
  const recent = page.getByRole("region", { name: "Recent activity" });
  await expect(recent.getByRole("listitem")).toHaveCount(1);
  await expect(recent.getByRole("listitem")).toContainText(
    new RegExp(`Buy.*${SYMBOL}`),
  );
});
