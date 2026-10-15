import { test, expect } from "@playwright/test";

// The Enable Banking setup guide in its side panel, on Admin → Integrations. It saves nothing
// on the server (its progress lives in this browser), so it runs beside the other specs.
// The wizard's half (open it at the Integrations step, skip, it closes) is in
// setup-and-login.spec.ts, the only spec that drives the wizard.

test("the guide docks beside the card, keeps its place over a reload, closes when the person leaves, and gives focus back", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/admin/integrations");

  const entry = page.locator('[data-guide-entry="enable-banking"]');
  await expect(entry).toHaveText("Set up Enable Banking: step by step");
  await entry.click();

  const panel = page.getByRole("complementary", {
    name: "Set up Enable Banking",
  });
  await expect(panel).toBeVisible();
  // Docked beside the card, never over it: the Application ID field stays in view.
  const field = page.getByLabel("Application ID");
  await expect(field).toBeVisible();
  const fieldBox = (await field.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(panelBox.x);

  await panel.getByRole("radio", { name: "Test banks (Sandbox)" }).check();
  const steps = panel.getByRole("list", { name: "Setup steps" });
  await expect(steps.getByRole("listitem")).toHaveCount(7);

  // The boxes of Enable Banking's form: the redirect URL copies exactly what the server sends.
  await steps
    .getByRole("button", { name: /Fill in your application's details/ })
    .click();
  const details = panel.getByRole("heading", {
    level: 3,
    name: "Fill in your application's details",
  });
  await expect(details).toBeVisible();
  await panel.getByRole("button", { name: "Copy redirect URL" }).click();
  await expect(
    panel.getByRole("button", { name: "Copy redirect URL" }),
  ).toHaveText("Copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const served = (await (
    await page.request.get("/api/v1/banking/callback-url")
  ).json()) as { url: string };
  expect(copied).toBe(served.url);

  // A reload finds the panel open on the same step, with the same banks chosen.
  await page.reload();
  await expect(panel).toBeVisible();
  await expect(details).toBeVisible();
  await expect(panel).toContainText("Test banks (Sandbox)");
  // The panel comes back before the page's card does. Once the card is in, its button says
  // the guide is beside it; until then there is no way in to give focus back to.
  await expect(entry).toHaveText("Guide open on the right");

  // The guide belongs to Integrations: going Home closes it.
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Dashboard" })
    .click();
  await expect(page).toHaveURL(/\/$/);
  await expect(panel).toBeHidden();

  // Back on Integrations it stays closed, and the way in offers to continue where it was.
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/integrations$/);
  await expect(entry).toHaveText("Set up Enable Banking: step by step");
  await expect(
    page.getByText("Step 4 of 7: Fill in your application's details"),
  ).toBeVisible();
  await expect(panel).toBeHidden();
  await entry.click();
  await expect(panel).toBeVisible();
  await expect(details).toBeVisible();

  // Closing puts focus back on the way in.
  await panel.getByRole("button", { name: "Close the guide" }).click();
  await expect(panel).toBeHidden();
  await expect(entry).toBeFocused();
  await expect(entry).toHaveText("Set up Enable Banking: step by step");
});
