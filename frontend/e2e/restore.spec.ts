import { test, expect } from "@playwright/test";
import { TOTP } from "otpauth";

// scripts/e2e.sh makes these: a CLI backup of the instance the other specs built, its login
// removed afterwards (reset-account), and the key the api generated.
const username = "e2e";
const password = "Correct-horse-battery-2026";
// scripts/e2e.sh writes this same token into .env.e2e; reset-account can't rotate it.
const setupToken = "e2e-setup-token";

test("a fresh start restores a backup and signs in as before", async ({
  page,
}) => {
  const { backup, key } = test.info().project.metadata as {
    backup: string;
    key: string;
  };
  await page.goto("/login");
  const secret = await page.evaluate(() =>
    localStorage.getItem("e2e.totpSecret"),
  );
  expect(secret).toBeTruthy();

  // reset-account removed the login, so the first screen asks how to start again.
  await page.goto("/setup");
  await page.getByRole("button", { name: "Restore from a backup" }).click();
  // One picker takes both files: a hidden multiple-file input behind "Choose files". The
  // "Backup files" group shares its name, hence the input selector.
  await page
    .getByLabel("Backup files", { exact: true })
    .and(page.locator('input[type="file"]'))
    .setInputFiles([backup, `${backup}.hmac`]);
  await page.getByLabel("Encryption key", { exact: true }).fill(key);
  await page.getByLabel("Setup token", { exact: true }).fill(setupToken);
  await page.getByRole("button", { name: "Restore this backup" }).click();

  // reset-account kept the household, so finpanel first takes a safety backup (the worker
  // polls its queue every 10 s), then parks the worker, swaps the data, and Docker restarts
  // the api.
  // A refusal shows an alert instead: fail on it at once, with its words, rather than wait out
  // the timeout for a heading that will never come.
  const restarting = page.getByRole("heading", {
    name: "finpanel is restarting with your restored data",
  });
  const refused = page.getByRole("alert");
  await expect(restarting.or(refused).first()).toBeVisible({
    timeout: 300_000,
  });
  if (!(await restarting.isVisible())) {
    throw new Error(
      `the restore was refused: ${await refused.first().innerText()}`,
    );
  }
  await expect(page).toHaveURL(/\/login\?restored=1$/, { timeout: 180_000 });
  await expect(
    page.getByText(
      "Backup restored. Sign in as you did on the finpanel it came from.",
    ),
  ).toBeVisible();

  await page.getByLabel(/^username/i).fill(username);
  await page.getByLabel(/^password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  const totp = new TOTP({ secret: secret!, digits: 6, period: 30 });
  // The next window's code, as the setup spec's second sign-in: the backup carries that sign-in's
  // counter (a code is never accepted twice), and when this spec follows it within a minute the
  // current window's code is at or below it. More than 30 s have passed since (the other specs,
  // the backup, the restore), so the next window is always past it.
  await page
    .getByLabel(/authentication code/i)
    .fill(totp.generate({ timestamp: Date.now() + 30_000 }));
  await page.getByRole("button", { name: /verify/i }).click();
  await expect(page).toHaveURL(/\/$/);

  // The data the setup spec wrote came back: its renamed category.
  await page.goto("/admin/categories");
  await expect(page.getByRole("row", { name: /housing/i })).toBeVisible();
});
