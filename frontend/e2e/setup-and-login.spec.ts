import { test, expect } from "@playwright/test";
import { TOTP } from "otpauth";

// No subdirectory: `e2e/` already exists (it's `testDir`), so writing directly into it needs
// no directory-creation step, which would otherwise need a Node "fs" type dependency this
// project doesn't otherwise carry.
const STORAGE_STATE_PATH = "e2e/user-storage-state.json";

const username = "e2e";
const password = "Correct-horse-battery-2026";
// scripts/e2e.sh writes this same token into .env.e2e for the throwaway stack.
const setupToken = "e2e-setup-token";

test("fresh instance: bootstrap + TOTP -> wizard -> TOTP set up again -> login -> admin", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup/);
  // A fresh install asks first: a new finpanel, or one restored from a backup.
  await page.getByRole("button", { name: "Set up a new finpanel" }).click();
  await expect(
    page.getByRole("heading", { name: /create your account/i }),
  ).toBeVisible();
  await page.getByLabel(/^username/i).fill(username);
  await page.getByLabel(/^password/i).fill(password);
  await page.getByLabel(/confirm password/i).fill(password);
  await page.getByLabel(/setup token/i).fill(setupToken);
  await page.getByRole("button", { name: /set password/i }).click();

  // Account created: 2FA is part of it, open at once, and Continue waits for it. Nothing
  // past this step can be read before (the server refuses a session without 2FA).
  const totpSection = page.getByRole("region", {
    name: "Set up two-factor authentication",
  });
  const firstSecret = (
    await totpSection.getByTestId("totp-secret").innerText()
  ).trim();
  await expect(
    page.getByRole("button", { name: /^continue$/i }),
  ).toBeDisabled();
  await totpSection
    .getByLabel(/authentication code/i)
    .fill(new TOTP({ secret: firstSecret, digits: 6, period: 30 }).generate());
  await totpSection.getByRole("button", { name: /^confirm$/i }).click();
  await expect(totpSection.getByTestId("recovery-code")).toHaveCount(10);
  await totpSection
    .getByRole("checkbox", { name: /saved these codes/i })
    .check();
  await page.getByRole("button", { name: /^continue$/i }).click();

  // The e2e stack sets no FINPANEL_MASTER_KEY, so the api generated one: shown once here.
  await expect(
    page.getByRole("heading", { name: /save your encryption key/i }),
  ).toBeVisible();
  await page.getByRole("button", { name: /reveal key/i }).click();
  const key = await page.getByTestId("encryption-key").innerText();
  expect(key.replace(/\s/g, "")).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  await page.getByRole("checkbox", { name: /i have saved this key/i }).check();
  await page.getByRole("button", { name: /^continue$/i }).click();

  await expect(page.getByRole("heading", { name: /household/i })).toBeVisible();
  await page.getByLabel(/household name/i).fill("E2E household");
  await expect(
    page.getByRole("switch", { name: /track children's savings/i }),
  ).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: /save & continue/i }).click();

  // Who else signs in: optional. e2e/people.spec.ts adds someone from Admin → General.
  await expect(
    page.getByRole("heading", { name: "Who else signs in?" }),
  ).toBeVisible();
  await expect(
    page.getByRole("list", { name: "People" }).getByText(username, {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: /skip this step/i }).click();

  // Integrations:the Enable Banking guide opens beside the wizard, and belongs to this
  // step - moving on closes it.
  await page
    .getByRole("button", { name: "Set up Enable Banking: step by step" })
    .click();
  const guide = page.getByRole("complementary", {
    name: "Set up Enable Banking",
  });
  await expect(guide).toBeVisible();
  await page.getByRole("button", { name: /skip this step/i }).click(); // integrations
  await expect(page.getByRole("row", { name: /rent/i })).toBeVisible(); // categories seeded
  await expect(guide).toBeHidden();
  await page.getByRole("button", { name: /^continue$/i }).click();

  await expect(page.getByRole("heading", { name: /^review$/i })).toBeVisible();
  await page.getByRole("button", { name: /finish setup/i }).click();
  await expect(page).toHaveURL(/\/$/);

  // The first person starts with tours on: the welcome opens by itself. Stopping them here
  // means the saved session, and every spec built on it, meets no overlay.
  const welcome = page.getByRole("dialog", { name: "Welcome tour" });
  await expect(welcome).toBeVisible();
  await welcome.getByRole("button", { name: "Stop showing tours" }).click();
  await expect(welcome).toBeHidden();

  // 2FA can't be turned off, only set up again: the password, then a new QR code.
  await page.goto("/admin/security");
  await expect(page.getByRole("button", { name: /disable/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Set up again" }).click();
  await page.getByLabel("Your password").fill(password);
  await page.getByRole("button", { name: /^continue$/i }).click();
  const secretText = await page.getByTestId("totp-secret").innerText();
  expect(secretText.trim()).not.toBe(firstSecret);
  const totp = new TOTP({ secret: secretText.trim(), digits: 6, period: 30 });
  // e2e/restore.spec.ts signs in after restoring this instance, two-factor included: it reads
  // the secret from the storage state saved at the end of this spec.
  await page.evaluate(
    (s) => localStorage.setItem("e2e.totpSecret", s),
    secretText.trim(),
  );
  await page.getByLabel(/authentication code/i).fill(totp.generate());
  await page.getByRole("button", { name: /^confirm$/i }).click();
  const recoveryCodes = page.getByTestId("recovery-code");
  await expect(recoveryCodes).toHaveCount(10);
  const codes = await recoveryCodes.allInnerTexts();
  expect(codes).toHaveLength(10);
  await page.getByRole("checkbox", { name: /saved these codes/i }).check();
  await page.getByRole("button", { name: /^done$/i }).click();
  await expect(
    page.getByText("Two-factor authentication set up again."),
  ).toBeVisible();

  // edit a category and revoke a session
  await page.goto("/admin/categories");
  const rent = page.getByRole("row", { name: /rent/i }).getByLabel(/^name$/i);
  await rent.fill("Housing");
  await rent.press("Enter");
  await expect(page.getByRole("row", { name: /housing/i })).toBeVisible();

  // second device logs in, first revokes it
  const other = await context.browser()!.newContext();
  const p2 = await other.newPage();
  await p2.goto("/login");
  await p2.getByLabel(/^username/i).fill(username);
  await p2.getByLabel(/^password/i).fill(password);
  await p2.getByRole("button", { name: /sign in/i }).click();
  await p2
    .getByLabel(/authentication code/i)
    .fill(totp.generate({ timestamp: Date.now() + 30_000 }));
  await p2.getByRole("button", { name: /verify/i }).click();
  await expect(p2).toHaveURL(/\/$/);

  await page.goto("/admin/security");
  await page
    .getByRole("button", { name: /^revoke/i })
    .first()
    .click();
  // Revoking is confirmed in a dialog before it happens. The other browser reloads only once
  // the revoke has answered, or it can still be let in.
  const revoked = page.waitForResponse(
    (r) =>
      r.request().method() === "DELETE" &&
      /\/api\/v1\/auth\/sessions\/[^/]+$/.test(r.url()),
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^revoke$/i })
    .click();
  expect((await revoked).ok()).toBe(true);
  await p2.reload();
  await expect(p2).toHaveURL(/\/login/);
  await other.close();

  // security headers on the SPA and API
  const res = await page.request.get("/api/v1/health");
  expect(res.headers()["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");

  const spaRes = await page.request.get("/");
  expect(spaRes.headers()["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  expect(spaRes.headers()["x-content-type-options"]).toBe("nosniff");

  // This is the `setup` project's whole job: every other spec depends on it (see
  // playwright.config.ts) and reuses this saved, already-authenticated session instead of
  // logging in again. Saved last, so a failure anywhere above leaves no state behind for a
  // dependent spec to build on.
  await page.context().storageState({ path: STORAGE_STATE_PATH });
});
