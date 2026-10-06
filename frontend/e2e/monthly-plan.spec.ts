import { test, expect, type Page } from "@playwright/test";

// Drives the monthly plan against the real stack: roles in Admin, then the plan itself.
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

test("creates the two accounts the plan will use", async ({ page }) => {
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
});

test("Admin > Monthly plan: roles, buffer, share and rounding", async ({
  page,
}) => {
  await page.goto("/admin/plan");

  const everyday = accountGroup(page, EVERYDAY);
  await expect(everyday).toBeVisible();
  await everyday.getByLabel(/^role$/i).selectOption({ label: "Everyday" });
  await everyday.getByLabel(/^buffer$/i).fill(BUFFER);
  await saveRow(page, EVERYDAY);

  const savings = accountGroup(page, SAVINGS);
  await savings.getByLabel(/^role$/i).selectOption({ label: "Savings" });
  await savings.getByLabel(/^share$/i).fill("100");
  await saveRow(page, SAVINGS);

  const rounded = page.waitForResponse(
    (r) =>
      ["PUT", "PATCH"].includes(r.request().method()) &&
      /\/api\/v1\/settings\//.test(r.url()),
  );
  await page.getByLabel(/^rounding$/i).selectOption({ label: "€10" });
  expect((await rounded).ok()).toBe(true);

  // Everything survives a reload.
  await page.reload();
  await expect(accountGroup(page, EVERYDAY).getByLabel(/^role$/i)).toHaveValue(
    "everyday",
  );
  await expect(
    accountGroup(page, EVERYDAY).getByLabel(/^buffer$/i),
  ).toHaveValue(/^100(\.0+)?$/);
  await expect(accountGroup(page, SAVINGS).getByLabel(/^role$/i)).toHaveValue(
    "savings",
  );
  await expect(accountGroup(page, SAVINGS).getByLabel(/^share$/i)).toHaveValue(
    /^100(\.0+)?$/,
  );
  await expect(page.getByLabel(/^rounding$/i)).toHaveValue("10");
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
