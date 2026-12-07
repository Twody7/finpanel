import { test, expect } from "@playwright/test";
import { TOTP } from "otpauth";

// The person `setup-and-login.spec.ts` created: their password confirms each people change.
const ownPassword = "Correct-horse-battery-2026";
const newUsername = "sam";
const newPassword = "Another-long-passphrase-2026";

test("a person added in the Household card finishes their own sign-in, and Remove signs them out", async ({
  page,
  context,
  browser,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/admin/general");
  const card = page.getByRole("region", { name: "Household" });
  const people = card.getByRole("list", { name: "People" });
  await expect(people.getByText("You", { exact: true })).toBeVisible();

  // Add: your own password first, then the temporary password, shown once.
  await card.getByRole("button", { name: "Add person" }).click();
  const add = page.getByRole("dialog", { name: "Add person" });
  await add.getByLabel("Username").fill(newUsername);
  await add.getByLabel("Your password").fill(ownPassword);
  await add.getByRole("button", { name: "Add person" }).click();
  const panel = page.getByRole("dialog", {
    name: `Temporary password for ${newUsername}`,
  });
  const copy = panel.getByRole("button", { name: "Copy temporary password" });
  await expect(copy).toBeFocused();
  const temporary = (await panel.locator("code").innerText()).trim();
  expect(temporary.length).toBeGreaterThanOrEqual(12);
  await copy.click();
  await expect(copy).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    temporary,
  );
  await panel.getByRole("button", { name: "Done" }).click();
  await expect(panel).toBeHidden();
  await expect(people.getByText(newUsername, { exact: true })).toBeVisible();
  await expect(people.getByText("Not set up yet")).toBeVisible();

  // The new person, on their own browser: the temporary password, a new one, then 2FA.
  const other = await browser.newContext();
  const p2 = await other.newPage();
  await p2.goto("/login");
  await p2.getByLabel(/^username/i).fill(newUsername);
  await p2.getByLabel(/^password/i).fill(temporary);
  await p2.getByRole("button", { name: /sign in/i }).click();
  await expect(
    p2.getByRole("heading", { name: "Choose your password" }),
  ).toBeVisible();
  await p2.getByLabel("Temporary password").fill(temporary);
  await p2.getByLabel("New password", { exact: true }).fill(newPassword);
  await p2.getByLabel("Confirm new password").fill(newPassword);
  await p2.getByRole("button", { name: "Save password" }).click();
  await expect(
    p2.getByRole("heading", { name: "Set up two-factor authentication" }),
  ).toBeVisible();
  const secret = (await p2.getByTestId("totp-secret").innerText()).trim();
  await p2
    .getByLabel(/authentication code/i)
    .fill(new TOTP({ secret, digits: 6, period: 30 }).generate());
  await p2.getByRole("button", { name: /^confirm$/i }).click();
  await expect(p2.getByTestId("recovery-code")).toHaveCount(10);
  await p2.getByRole("checkbox", { name: /saved these codes/i }).check();
  await p2.getByRole("button", { name: "Open finpanel" }).click();
  await expect(p2).toHaveURL(/\/$/);
  // A person added after the tours shipped has them on: the welcome opens on their first visit.
  const welcome = p2.getByRole("dialog", { name: "Welcome tour" });
  await expect(welcome).toBeVisible();
  await welcome.getByRole("button", { name: "Not now" }).click();
  await expect(welcome).toBeHidden();
  await expect(p2.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  // Back on the first browser: sam has signed in; Remove asks for your password again.
  await page.reload();
  await expect(people.getByText("Not set up yet")).toHaveCount(0);
  await card.getByRole("button", { name: `Remove ${newUsername}` }).click();
  const remove = page.getByRole("dialog", { name: `Remove ${newUsername}?` });
  await remove.getByLabel("Your password").fill(ownPassword);
  await remove.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText(`${newUsername} removed.`)).toBeVisible();
  await expect(people.getByText(newUsername, { exact: true })).toHaveCount(0);

  // Their sessions went with them: the next page they open is sign-in.
  await p2.reload();
  await expect(p2).toHaveURL(/\/login/);
  await other.close();

  // The audit log keeps what they did, under their name, marked removed.
  await page.goto("/admin/audit");
  await expect(
    page.getByRole("cell", { name: `${newUsername} (removed)` }).first(),
  ).toBeVisible();
});
