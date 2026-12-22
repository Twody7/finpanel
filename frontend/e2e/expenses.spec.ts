import { test, expect, type Page } from "@playwright/test";

// Drives the Expenses additions against the real stack:
// - an entry added by hand, which offers no web search (only a bank's text is looked up;
//   this stack has no bank entries, so the search link itself is the unit tests');
// - an edit from its view, and a named rule with an exact amount;
// - a delete with undo, and the household's search engine.
// It runs last (project "expenses" in playwright.config.ts) and in serial, on its own
// invented cash account: each step builds on the one before.
test.describe.configure({ mode: "serial" });

const WALLET = "E2E Wallet";
const SHOP = "E2E Corner Bakery";

const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const expenses = (page: Page) =>
  page.goto(`/expenses?month=${thisMonth()}&view=all`);
const row = (page: Page) => page.getByRole("row", { name: new RegExp(SHOP) });

// An entry typed by hand has nothing to look up: no search on its row, none in its menu.
async function expectNoWebSearch(page: Page) {
  await expect(row(page).getByRole("link", { name: /^Search/ })).toHaveCount(0);
  await expect(row(page).getByRole("button", { name: /^Search/ })).toHaveCount(
    0,
  );
  await row(page)
    .getByRole("button", { name: `More actions for ${SHOP}` })
    .click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Search/ })).toHaveCount(0);
  // Its view's pencil is the one way to edit it: the menu offers no Edit.
  await expect(page.getByRole("menuitem", { name: /^Edit/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

async function rowAction(page: Page, item: string) {
  await row(page)
    .getByRole("button", { name: `More actions for ${SHOP}` })
    .click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

test("adds a cash account to add entries to", async ({ page }) => {
  await page.goto("/admin/accounts");
  await page.getByRole("button", { name: /add manually/i }).click();
  const dialog = page.getByRole("dialog", { name: /add a manual account/i });
  await dialog.getByLabel(/^name$/i).fill(WALLET);
  await dialog.getByLabel(/^type$/i).selectOption({ label: "Physical cash" });
  await dialog.getByLabel(/^currency$/i).selectOption({ value: "EUR" });
  await dialog.getByLabel(/^opening balance$/i).fill("50.00");
  await dialog.getByRole("button", { name: /^add account$/i }).click();
  await expect(dialog).not.toBeVisible();
});

test("adds a transaction by hand, categorised", async ({ page }) => {
  await expenses(page);
  // In the transactions table's header (or the empty month's state), not the page header.
  const pageHeader = page
    .locator("header")
    .filter({ has: page.getByRole("heading", { level: 1, name: "Expenses" }) });
  await expect(
    pageHeader.getByRole("button", { name: "Previous month" }),
  ).toBeVisible();
  await expect(
    pageHeader.getByRole("button", { name: "Add transaction" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Add transaction", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add a transaction" });
  // The account is offered only while more than one is shown in Expenses.
  const account = dialog.getByLabel("Account", { exact: true });
  if (await account.count())
    await account.selectOption({ label: `${WALLET} · EUR` });
  const description = dialog.getByLabel("Description", { exact: true });
  await description.fill(SHOP);
  // Selecting the text right to left and letting go past the dialog's edge (on the
  // backdrop) keeps the dialog open: only a press and release on the backdrop close it.
  const field = await description.boundingBox();
  const box = await dialog.boundingBox();
  if (!field || !box) throw new Error("the dialog has no layout");
  const y = field.y + field.height / 2;
  await page.mouse.move(field.x + field.width - 4, y);
  await page.mouse.down();
  await page.mouse.move(Math.max(box.x - 24, 1), y, { steps: 5 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect(description).toHaveValue(SHOP);
  await expect(
    dialog.getByRole("button", { name: "Money out", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await dialog.getByLabel("Amount (EUR)", { exact: true }).fill("3.50");
  await dialog
    .getByLabel("Category", { exact: true })
    .selectOption({ label: "🍽️ Food" });
  await dialog
    .getByRole("button", { name: "Add transaction", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(row(page)).toContainText("3.50");
  await expect(row(page)).toContainText("Added by hand");
});

test("offers no web search on an entry added by hand", async ({ page }) => {
  await expenses(page);
  await expect(row(page)).toContainText("Added by hand");
  await expectNoWebSearch(page);
});

test("edits it from its view", async ({ page }) => {
  await expenses(page);
  // A click on the row's description opens its view; the pencil turns it into the editor.
  await row(page).getByText(SHOP, { exact: true }).click();
  const view = page.getByRole("dialog", { name: SHOP });
  await expect(view).toContainText("3.50");
  await view.getByRole("button", { name: "Edit transaction" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit transaction" });
  await dialog.getByLabel("Amount (EUR)", { exact: true }).fill("4.20");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  // Save goes back to the view, with the saved amount; × closes it.
  await expect(dialog).not.toBeVisible();
  await expect(view).toContainText("4.20");
  await view.getByRole("button", { name: "Close", exact: true }).click();
  await expect(view).not.toBeVisible();
  await expect(row(page)).toContainText("4.20");
});

test("names a rule and limits it to the entry's amount", async ({ page }) => {
  await expenses(page);
  await rowAction(page, "Create rule");
  const dialog = page.getByRole("dialog", { name: "New rule" });
  await expect(
    dialog.getByLabel("Matches when the description contains"),
  ).toHaveValue(/corner bakery/);
  await dialog.getByLabel("Name (optional)").fill("E2E Bakery");
  await dialog.getByRole("button", { name: /Use this entry’s amount/ }).click();
  // The entry's sign is proven here, not on the row (whose checks match "4.20" whatever its
  // sign): the rule dialog reads the stored amount back as money out.
  await expect(dialog.getByLabel("Amount", { exact: true })).toHaveValue("out");
  await expect(dialog.getByLabel(/^Exact amount/)).toHaveValue("4.20");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await expect(dialog).not.toBeVisible();
  await page.goto(`/expenses/rules?month=${thisMonth()}`);
  // Rules use no month: the page header has no switcher there.
  await expect(
    page
      .locator("header")
      .filter({
        has: page.getByRole("heading", { level: 1, name: "Expenses" }),
      })
      .getByRole("button", { name: "Previous month" }),
  ).toHaveCount(0);
  const rule = page.getByRole("row", { name: /E2E Bakery/ });
  await expect(rule).toContainText("corner bakery");
  await expect(rule).toContainText("4.20");
});

test("deletes it, then undoes the delete", async ({ page }) => {
  await expenses(page);
  await rowAction(page, "Delete transaction");
  await expect(page.getByText(`Deleted “${SHOP}”`)).toBeVisible();
  await expect(row(page)).toHaveCount(0);
  // The Undo's own request: when the row doesn't come back, this says whether Undo was sent
  // and what the server answered, rather than only that the row is missing.
  const undelete = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith("/api/v1/transactions/undelete"),
  );
  await page.getByRole("button", { name: "Undo" }).click();
  expect((await undelete).status()).toBe(201);
  await expect(row(page)).toContainText("4.20");
  // Back with its outcome, not only its fields.
  await expect(row(page)).toContainText("Food");
});

test("keeps the household's search engine", async ({ page }) => {
  await page.goto("/admin/integrations");
  const card = page.getByRole("region", { name: "Web search" });
  await card.getByLabel("Search engine").selectOption("duckduckgo");
  // The select shows the choice before it is stored: reload only once the save has answered,
  // or the page can read the old engine back.
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      r.url().endsWith("/api/v1/settings/expenses.search_engine"),
  );
  await card.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(
    page
      .getByRole("region", { name: "Web search" })
      .getByLabel("Search engine"),
  ).toHaveValue("duckduckgo");
  // Still nothing to look up on the entry typed by hand, whatever the engine.
  await expenses(page);
  await expectNoWebSearch(page);
});

test("the rule's matched count opens the entries it counted, and Back returns to the month", async ({
  page,
}) => {
  // The bakery entry was categorised by hand, so the rule never set it. A second one, left
  // to categorise, is the rule's to sort as it arrives. Last in the file: from here on two
  // rows carry the shop's name.
  await expenses(page);
  await page
    .getByRole("button", { name: "Add transaction", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add a transaction" });
  const account = dialog.getByLabel("Account", { exact: true });
  if (await account.count())
    await account.selectOption({ label: `${WALLET} · EUR` });
  await dialog.getByLabel("Description", { exact: true }).fill(SHOP);
  await dialog.getByLabel("Amount (EUR)", { exact: true }).fill("4.20");
  await dialog
    .getByRole("button", { name: "Add transaction", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();

  await page.goto(`/expenses/rules?month=${thisMonth()}`);
  const matched = page
    .getByRole("row", { name: /E2E Bakery/ })
    .getByRole("link", { name: /^Show the .*“E2E Bakery” matched in \d{4}$/ });
  await expect(matched).toHaveText(/^\d+$/);
  const figure = Number(await matched.textContent());
  expect(figure).toBeGreaterThan(0);
  await matched.click();

  // Rule mode: the rule's year, not a month.
  await expect(page).toHaveURL(/[?&]rule=/);
  await expect(page).toHaveURL(/[?&]year=\d{4}/);
  await expect(page).toHaveURL(new RegExp(`[?&]month=${thisMonth()}`));
  await expect(
    page.getByText(
      new RegExp(`^${figure} entr(y|ies) matched by “E2E Bakery” in \\d{4}$`),
    ),
  ).toBeVisible();
  // The list's total is the Rules tab's figure.
  await expect(
    page.getByText(new RegExp(`^1–\\d+ of ${figure}$`)),
  ).toBeVisible();
  const pageHeader = page
    .locator("header")
    .filter({ has: page.getByRole("heading", { level: 1, name: "Expenses" }) });
  await expect(
    pageHeader.getByRole("button", { name: "Previous month" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add transaction", exact: true }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: /^Back to / }).click();
  await expect(page).not.toHaveURL(/[?&]rule=/);
  await expect(
    pageHeader.getByRole("button", { name: "Previous month" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add transaction", exact: true }),
  ).toBeVisible();
});
