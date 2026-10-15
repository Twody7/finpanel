import { test, expect, type Page } from "@playwright/test";

// Drives the monthly plan against the real stack: roles on the Accounts tab, buffer and share in
// Admin → Monthly plan, then the plan itself.
//
// Like `accounts.spec.ts` this depends on `setup-and-login.spec.ts` (via the `setup` project)
// for a session, and the `plan` project (playwright.config.ts) runs it after `accounts.spec.ts`
// rather than beside it. It runs in serial: each step builds on the one before, the way a household
// would work through it. The instance is shared with `accounts.spec.ts`, which leaves its own
// accounts behind; those start "Not in the routine" and never take a role here, so only the
// two accounts below count, and the figures are exact.
test.describe.configure({ mode: "serial" });

const EVERYDAY = "E2E Everyday";
const SAVINGS = "E2E Savings";
const EVERYDAY_BALANCE = "1000.00";
const BUFFER = "100";
const SAVINGS_BALANCE = "0.00";
// 1,000 balance - 100 buffer, nothing recurring: the whole of it goes to the one 100% account.
const AVAILABLE = "900.00";

async function createManualAccount(
  page: Page,
  opts: { name: string; amount: string },
) {
  await page.getByRole("button", { name: /add manually/i }).click();
  const dialog = page.getByRole("dialog", { name: /add a manual account/i });
  await dialog.getByLabel(/^name$/i).fill(opts.name);
  await dialog
    .getByLabel(/^type$/i)
    .selectOption({ label: "Cash at a broker" });
  await dialog.getByLabel(/^currency$/i).selectOption({ value: "EUR" });
  await dialog.getByLabel(/^opening balance$/i).fill(opts.amount);
  await dialog.getByRole("button", { name: /^add account$/i }).click();
  await expect(dialog).not.toBeVisible();
}

// "E2E Everyday" must not also match another account whose name merely starts with it.
const accountRow = (name: string) => new RegExp(`${name}(?! checking)`);

function accountGroup(page: Page, name: string) {
  return page.getByRole("group", { name, exact: true });
}

async function saveRow(page: Page, name: string) {
  const saved = page.waitForResponse(
    (r) =>
      ["PUT", "PATCH", "POST", "DELETE"].includes(r.request().method()) &&
      /\/api\/v1\/plan\//.test(r.url()),
  );
  await accountGroup(page, name)
    .getByRole("button", { name: /^save$/i })
    .click();
  expect((await saved).ok()).toBe(true);
}

test("creates the two accounts the plan will use, and offers each a role", async ({
  page,
}) => {
  await page.goto("/admin/accounts");
  await createManualAccount(page, {
    name: EVERYDAY,
    amount: EVERYDAY_BALANCE,
  });
  await createManualAccount(page, { name: SAVINGS, amount: SAVINGS_BALANCE });

  await expect(
    page.getByRole("row", { name: accountRow(EVERYDAY) }),
  ).toContainText("1,000.00");
  await expect(
    page.getByRole("row", { name: accountRow(SAVINGS) }),
  ).toContainText("0.00");

  // Each new account is offered a role at once, saved once settled on: Savings leaves
  // Expenses, Everyday stays in. Buffers and shares are Admin → Monthly plan's.
  const offer = page.getByRole("region", {
    name: /name your new accounts? and give (it|them) a role/i,
  });
  const giveRole = async (name: string, label: string) => {
    const group = offer.getByRole("group", { name, exact: true });
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        /\/api\/v1\/plan\/settings\/accounts\//.test(r.url()),
    );
    await group.getByLabel(/^role$/i).selectOption({ label });
    expect((await saved).ok()).toBe(true);
    return group.getByRole("switch", { name: /show in expenses/i });
  };
  const savingsShown = await giveRole(SAVINGS, "Savings");
  const everydayShown = await giveRole(EVERYDAY, "Everyday");
  await expect(savingsShown).toHaveAttribute("aria-checked", "false");
  await expect(everydayShown).toHaveAttribute("aria-checked", "true");
  await expect(offer.getByLabel(/^share$/i)).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: accountRow(SAVINGS) }),
  ).toContainText("Not in Expenses");
  await offer.getByRole("button", { name: /^done$/i }).click();
  await expect(offer).toHaveCount(0);
});

test("Accounts: Show in Expenses can be turned back on, and stays as set", async ({
  page,
}) => {
  await page.goto("/admin/accounts");
  const open = async () => {
    await page.getByRole("button", { name: `Settings for ${SAVINGS}` }).click();
    return page.getByRole("dialog", { name: SAVINGS });
  };
  const toggle = async (to: "true" | "false") => {
    const dialog = await open();
    const shown = dialog.getByRole("switch", { name: /show in expenses/i });
    const patched = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        /\/api\/v1\/accounts\//.test(r.url()),
    );
    await shown.click();
    expect((await patched).ok()).toBe(true);
    await expect(shown).toHaveAttribute("aria-checked", to);
    await dialog.getByRole("button", { name: "Close" }).last().click();
  };
  await toggle("true");
  await page.reload();
  await expect(
    page.getByRole("row", { name: accountRow(SAVINGS) }),
  ).not.toContainText("Not in Expenses");
  // Back off, so the rest of the run has a savings account kept out of Expenses.
  await toggle("false");
  await page.reload();
  await expect(
    page.getByRole("row", { name: accountRow(SAVINGS) }),
  ).toContainText("Not in Expenses");
});

test("Admin > Monthly plan: buffer, share and rounding", async ({ page }) => {
  await page.goto("/admin/plan");

  // The roles were chosen on the Accounts tab: here they are text, with a way back there.
  const roleOf = (name: string) =>
    accountGroup(page, name).getByRole("definition");
  const changeLink = (name: string) =>
    accountGroup(page, name).getByRole("link", {
      name: `Change on Accounts: ${name}`,
      exact: true,
    });

  const everyday = accountGroup(page, EVERYDAY);
  await expect(everyday).toBeVisible();
  await expect(roleOf(EVERYDAY)).toContainText("Everyday");
  await expect(changeLink(EVERYDAY)).toHaveText("Change on Accounts");
  await expect(everyday.getByRole("combobox")).toHaveCount(0);
  await everyday.getByLabel(/^buffer$/i).fill(BUFFER);
  await saveRow(page, EVERYDAY);

  const savings = accountGroup(page, SAVINGS);
  await expect(roleOf(SAVINGS)).toContainText("Savings");
  await expect(changeLink(SAVINGS)).toHaveText("Change on Accounts");
  const share = savings.getByLabel(/^share$/i);
  // A new Savings account starts at a 0% share.
  await expect(share).toHaveValue(/^0(\.0+)?$/);
  await share.fill("100");
  // The slider moves the share in 5% steps, from the keyboard too.
  await savings.getByRole("slider", { name: /share in 5% steps/i }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(share).toHaveValue("95");
  await page.keyboard.press("ArrowRight");
  await expect(share).toHaveValue("100");
  await saveRow(page, SAVINGS);

  const rounded = page.waitForResponse(
    (r) =>
      ["PUT", "PATCH"].includes(r.request().method()) &&
      /\/api\/v1\/settings\//.test(r.url()),
  );
  await page.getByLabel(/^rounding$/i).selectOption({ label: "€10" });
  expect((await rounded).ok()).toBe(true);

  // Everything survives a reload, the roles included: saving never changed them.
  await page.reload();
  await expect(roleOf(EVERYDAY)).toContainText("Everyday");
  await expect(
    accountGroup(page, EVERYDAY).getByLabel(/^buffer$/i),
  ).toHaveValue("100.00");
  await expect(roleOf(SAVINGS)).toContainText("Savings");
  await expect(accountGroup(page, SAVINGS).getByLabel(/^share$/i)).toHaveValue(
    /^100(\.0+)?$/,
  );
  await expect(page.getByLabel(/^rounding$/i)).toHaveValue("10");
});

test("Home: Everyday money shows the everyday balance", async ({ page }) => {
  await page.goto("/");
  const band = page.getByRole("region", { name: /this month at a glance/i });
  // A <dt> takes no accessible name from its text, so it is found by that text.
  const term = band.getByRole("term").filter({ hasText: /^Everyday money$/ });
  // The plain balance: the 100 buffer set above is never taken off on Home.
  const value = term.locator("xpath=following-sibling::dd[1]");
  // Any grouping and decimal separator: the household's number format decides them.
  await expect(value).toContainText(/1\D?000\D00/);
  await expect(value).not.toContainText(/900\D00/);
  await expect(term.getByRole("link")).toHaveAttribute("href", "/plan");
  await expect(page.getByText(/after buffers/i)).toHaveCount(0);
});

test("the plan is ready, confirms, and the checklist closes the loop", async ({
  page,
}) => {
  await page.goto("/plan");

  await expect(
    page.getByRole("status", { name: /plan status/i }),
  ).toContainText("Ready to split");
  const available = page.getByRole("region", { name: /available to split/i });
  await expect(available).toContainText(AVAILABLE);
  await expect(page.getByRole("region", { name: /^split$/i })).toContainText(
    AVAILABLE,
  );

  await page.getByRole("button", { name: /^confirm plan$/i }).click();
  // A fresh instance has no earlier month open, so the soft gate shouldn't show; if it does,
  // plan anyway rather than fail on an unrelated prompt.
  const gate = page.getByRole("button", { name: /^plan anyway$/i });
  try {
    await gate.waitFor({ state: "visible", timeout: 1500 });
    await gate.click();
  } catch {
    // No gate: the plan was confirmed straight away.
  }
  await expect(
    page.getByRole("status", { name: /plan status/i }),
  ).toContainText("Planned");

  const checklist = page.getByRole("region", { name: /transfer checklist/i });
  const line = checklist.getByRole("listitem", { name: SAVINGS });
  await expect(line).toContainText(AVAILABLE);
  await line.getByRole("button", { name: /^mark as done$/i }).click();
  await expect(line).toContainText("Done by hand");

  await line
    .getByRole("button", {
      name: new RegExp(
        `add .*${AVAILABLE.replace(".", "\\.")}.* to ${SAVINGS}`,
        "i",
      ),
    })
    .click();

  // The balance really moved: Admin > Accounts shows it.
  await page.goto("/admin/accounts");
  await expect(
    page.getByRole("row", { name: accountRow(SAVINGS) }),
  ).toContainText(AVAILABLE);
});
