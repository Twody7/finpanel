import { test, expect, type Page } from "@playwright/test";

// A real bank redirect cannot run in CI and no test-only bypass is added to production code
// to fake one (see docs/superpowers/specs/2026-09-13-bank-sync-design.md §11); the sandbox
// consent flow against Mock ASPSP is verified by hand instead. These specs cover everything
// reachable without a bank connection: manual accounts and the accounts tab.
//
// This file depends on `setup-and-login.spec.ts` (via the `setup` project in
// playwright.config.ts) for an authenticated session, and the wizard that spec drives skips
// the integrations step — so on the fresh instance these tests start against, no Enable
// Banking application id is stored yet. That is the exact prerequisite-empty-state fixture
// the first test below needs, which is why it must run before any other test in this file
// adds an account and leaves the tab no longer empty.
//
// The rest build on each other the same way a household would actually work through the tab
// (create an account, rename it in its settings, correct its balance, check Home, add a second account in
// another currency, archive/restore one, check Home again), so `serial` mode makes that order
// a visible, enforced property of the file rather than an accident of declaration order.
//
// The second manual account exists purely to set up the two-currency Home check below: the
// archive/restore test that runs before it no longer needs a spare active account to keep the
// archived-accounts disclosure reachable — `AccountsTab` renders that disclosure itself,
// outside the accounts-list gate, so it stays reachable even when the archived account is a
// household's only one.
test.describe.configure({ mode: "serial" });

const EUR_ACCOUNT_NAME = "E2E Everyday checking";
const RENAMED_ACCOUNT_NAME = "E2E Household checking";
const OPENING_BALANCE = "820.50";
const UPDATED_BALANCE = "915.25";
const USD_ACCOUNT_NAME = "E2E Travel cash";
const USD_BALANCE = "60.00";

/**
 * `Numeric(18,4)` round-trips with its full scale (e.g. "820.5000"), so a raw `<input>`
 * value read back from the API must be matched with a prefix regex, never the two-decimal
 * string we typed. Formatted display text (`formatMoney`) always renders exactly two
 * fraction digits for EUR/USD, so those stay plain substring checks.
 */
const rawValue = (amount: string) =>
  new RegExp(`^${amount.replace(".", "\\.")}0*$`);

async function openManualAccountDialog(page: Page) {
  await page.getByRole("button", { name: /add manually/i }).click();
  return page.getByRole("dialog", { name: /add a manual account/i });
}

async function createManualAccount(
  page: Page,
  opts: { name: string; kindLabel: string; currency: string; amount: string },
) {
  const dialog = await openManualAccountDialog(page);
  await dialog.getByLabel(/^name$/i).fill(opts.name);
  await dialog.getByLabel(/^type$/i).selectOption({ label: opts.kindLabel });
  // Currency is a dropdown (defaulting to the household's base currency), not free text; a
  // real bank's own account currencies aren't a household's to type in.
  await dialog.getByLabel(/^currency$/i).selectOption({ value: opts.currency });
  await dialog.getByLabel(/^opening balance$/i).fill(opts.amount);
  await dialog.getByRole("button", { name: /^add account$/i }).click();
  await expect(dialog).not.toBeVisible();
}

test("the unconfigured prerequisite state: no dead 'Connect a bank' button", async ({
  page,
}) => {
  await page.goto("/admin/accounts");

  await expect(
    page.getByRole("heading", { name: /connect your bank accounts/i }),
  ).toBeVisible();
  await expect(
    page.getByText(
      /register your own enable banking application in integrations/i,
    ),
  ).toBeVisible();

  // A dead button that fails on click is exactly what this empty state exists to prevent.
  await expect(
    page.getByRole("button", { name: /^connect a bank$/i }),
  ).toHaveCount(0);

  const toIntegrations = page.getByRole("link", {
    name: /set up enable banking/i,
  });
  await expect(toIntegrations).toBeVisible();
  await toIntegrations.click();
  await expect(page).toHaveURL(/\/admin\/integrations$/);
  // Admin's sections are links in a nav (each is its own URL), not ARIA tabs.
  await expect(
    page
      .getByRole("navigation", { name: /admin sections/i })
      .getByRole("link", { name: /^integrations$/i }),
  ).toHaveAttribute("aria-current", "page");
});

test("creates a manual account: name, kind, currency, opening balance", async ({
  page,
}) => {
  await page.goto("/admin/accounts");

  await createManualAccount(page, {
    name: EUR_ACCOUNT_NAME,
    kindLabel: "Cash at a broker",
    currency: "EUR",
    amount: OPENING_BALANCE,
  });

  const row = page.getByRole("row", { name: new RegExp(EUR_ACCOUNT_NAME) });
  await expect(row).toBeVisible();
  // The humanized label, never the raw "broker_cash" slug.
  await expect(row).toContainText("Cash at a broker");
  await expect(row).not.toContainText("broker_cash");
  await expect(row).toContainText(OPENING_BALANCE);
});

test("renames the account in its settings and the name persists across a reload", async ({
  page,
}) => {
  await page.goto("/admin/accounts");

  // The row has no rename field of its own: its settings are where the name is edited.
  await expect(page.getByLabel(`Rename ${EUR_ACCOUNT_NAME}`)).toHaveCount(0);
  await page
    .getByRole("button", { name: `Settings for ${EUR_ACCOUNT_NAME}` })
    .click();
  const dialog = page.getByRole("dialog", { name: EUR_ACCOUNT_NAME });
  const nameField = dialog.getByLabel(/^name$/i);
  await expect(nameField).toHaveValue(EUR_ACCOUNT_NAME);
  await nameField.fill(RENAMED_ACCOUNT_NAME);
  // Wait for the PATCH itself, or the reload below aborts it.
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" && /\/api\/v1\/accounts\//.test(r.url()),
  );
  await nameField.blur();
  expect((await saved).ok()).toBe(true);

  // The dialog's title and the row follow the new name without a reload.
  const renamed = page.getByRole("dialog", { name: RENAMED_ACCOUNT_NAME });
  await expect(renamed).toBeVisible();
  await renamed.getByRole("button", { name: "Close" }).last().click();
  await expect(renamed).not.toBeVisible();
  await expect(
    page.getByRole("row", { name: new RegExp(RENAMED_ACCOUNT_NAME) }),
  ).toBeVisible();

  await page.reload();

  await expect(
    page.getByRole("row", { name: new RegExp(RENAMED_ACCOUNT_NAME) }),
  ).toBeVisible();
  // The old name is gone, not just the new one present.
  await expect(
    page.getByRole("row", { name: new RegExp(EUR_ACCOUNT_NAME) }),
  ).toHaveCount(0);
});

test("updates the balance through the Manage dialog, saved only on explicit Save", async ({
  page,
}) => {
  await page.goto("/admin/accounts");

  async function openManageDialog() {
    await page
      .getByRole("button", { name: `Settings for ${RENAMED_ACCOUNT_NAME}` })
      .click();
    return page.getByRole("dialog", { name: RENAMED_ACCOUNT_NAME });
  }

  let dialog = await openManageDialog();
  const balanceField = dialog.getByLabel(/^balance in [A-Z]{3}$/i);
  await expect(balanceField).toHaveValue(rawValue(OPENING_BALANCE));
  // The previous value stays visible while editing, so a mistyped balance is never the only
  // number on screen.
  await expect(dialog.getByText("Currently")).toContainText(OPENING_BALANCE);

  // Type a new value and move focus away without saving: blur alone must never commit a
  // balance change, since a mistyped category name is an annoyance but a mistyped balance
  // silently becomes the household's net worth.
  await balanceField.fill(UPDATED_BALANCE);
  await balanceField.blur();
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).not.toBeVisible();

  await expect(
    page.getByRole("row", { name: new RegExp(RENAMED_ACCOUNT_NAME) }),
  ).toContainText(OPENING_BALANCE);
  await expect(
    page.getByRole("row", { name: new RegExp(RENAMED_ACCOUNT_NAME) }),
  ).not.toContainText(UPDATED_BALANCE);

  // Reopen: the field is back to the still-saved value, then commit through Save this time.
  dialog = await openManageDialog();
  await expect(dialog.getByLabel(/^balance in [A-Z]{3}$/i)).toHaveValue(
    rawValue(OPENING_BALANCE),
  );
  await dialog.getByLabel(/^balance in [A-Z]{3}$/i).fill(UPDATED_BALANCE);
  await dialog.getByRole("button", { name: /^save$/i }).click();
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).not.toBeVisible();

  const row = page.getByRole("row", {
    name: new RegExp(RENAMED_ACCOUNT_NAME),
  });
  await expect(row).toContainText(UPDATED_BALANCE);
  await expect(row).not.toContainText(OPENING_BALANCE);
});

test("Home, single currency: balance shown, no no-conversion note", async ({
  page,
}) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: /^accounts$/i }),
  ).toBeVisible();
  await expect(page.getByTestId("account-rows")).toContainText(
    RENAMED_ACCOUNT_NAME,
  );
  await expect(page.getByTestId("account-rows")).toContainText(UPDATED_BALANCE);

  // A disclaimer about a problem this single-currency household does not have is noise.
  await expect(
    page.getByText("Each currency is totalled on its own."),
  ).toHaveCount(0);
});

test("adds a second manual account in a different currency", async ({
  page,
}) => {
  await page.goto("/admin/accounts");

  await createManualAccount(page, {
    name: USD_ACCOUNT_NAME,
    kindLabel: "Physical cash",
    currency: "USD",
    amount: USD_BALANCE,
  });

  const row = page.getByRole("row", { name: new RegExp(USD_ACCOUNT_NAME) });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Physical cash");
  await expect(row).toContainText(USD_BALANCE);
});

test("archives and restores an account", async ({ page }) => {
  await page.goto("/admin/accounts");

  await page
    .getByRole("button", { name: `Settings for ${RENAMED_ACCOUNT_NAME}` })
    .click();
  // Scoped with `.last()`: once the confirm dialog is open, its title ("Archive {name}?")
  // also contains the account's name, so an unscoped `getByRole("dialog", { name })` would
  // match both dialogs at once. The manage dialog is the one that opened first.
  const manageDialog = page
    .getByRole("dialog", { name: RENAMED_ACCOUNT_NAME })
    .last();
  await manageDialog.getByRole("button", { name: /^archive$/i }).click();

  const confirmDialog = page.getByRole("dialog", {
    name: `Archive ${RENAMED_ACCOUNT_NAME}?`,
  });
  await confirmDialog
    .getByRole("button", { name: /^archive account$/i })
    .click();
  await expect(confirmDialog).not.toBeVisible();

  // Gone from the main list...
  await expect(
    page.getByRole("row", { name: new RegExp(RENAMED_ACCOUNT_NAME) }),
  ).toHaveCount(0);
  // ...and the other account, unaffected, is still there.
  await expect(
    page.getByRole("row", { name: new RegExp(USD_ACCOUNT_NAME) }),
  ).toBeVisible();

  // ...and present, with a way back, under the archived disclosure.
  const archivedDisclosure = page.getByText(/1 archived account/i);
  await expect(archivedDisclosure).toBeVisible();
  await archivedDisclosure.click();
  const restoreButton = page.getByRole("button", {
    name: `Restore ${RENAMED_ACCOUNT_NAME}`,
  });
  await expect(restoreButton).toBeVisible();
  await restoreButton.click();

  await expect(
    page.getByRole("row", { name: new RegExp(RENAMED_ACCOUNT_NAME) }),
  ).toBeVisible();
});

test("Home, two currencies: a total per currency, no combined figure, note appears", async ({
  page,
}) => {
  await page.goto("/");

  const totals = page.getByTestId("currency-totals");
  const eurTotal = totals.locator('[aria-label="EUR total"]');
  const usdTotal = totals.locator('[aria-label="USD total"]');

  // One total per currency: the per-currency branch is the only place either of these
  // aria-labels renders, and it is mutually exclusive with the single combined-figure
  // branch in BalancesCard — so their presence here is itself proof no combined figure was
  // computed.
  await expect(eurTotal).toBeVisible();
  await expect(eurTotal).toContainText(UPDATED_BALANCE);
  await expect(usdTotal).toBeVisible();
  await expect(usdTotal).toContainText(USD_BALANCE);

  // Now that there is a real discrepancy to explain, the note is not noise.
  await expect(
    page.getByText("Each currency is totalled on its own."),
  ).toBeVisible();

  await expect(page.getByTestId("account-rows")).toContainText(
    RENAMED_ACCOUNT_NAME,
  );
  await expect(page.getByTestId("account-rows")).toContainText(
    USD_ACCOUNT_NAME,
  );
});

test("deleting an account: Manage, Delete, type its name, and it is gone from both lists", async ({
  page,
}) => {
  const name = "E2E Disposable";
  await page.goto("/admin/accounts");
  await createManualAccount(page, {
    name,
    kindLabel: "Physical cash",
    currency: "EUR",
    amount: "10.00",
  });
  await expect(page.getByRole("row", { name: new RegExp(name) })).toBeVisible();

  await page.getByRole("button", { name: `Settings for ${name}` }).click();
  await page
    .getByRole("dialog", { name })
    .getByRole("button", { name: /^delete$/i })
    .click();

  const confirm = page.getByRole("dialog", { name: `Delete ${name}?` });
  const deleteButton = confirm.getByRole("button", {
    name: /^delete account$/i,
  });
  // Nothing happens until the name is typed (and the counts have loaded).
  await expect(deleteButton).toBeDisabled();
  await confirm
    .getByRole("textbox", { name: /type .* to confirm/i })
    .fill(name);
  await expect(deleteButton).toBeEnabled();
  await deleteButton.click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(
    0,
  );
  // Deleted, not archived: there is no archived disclosure to find it in either.
  await expect(page.getByText(/archived account/i)).toHaveCount(0);
});
