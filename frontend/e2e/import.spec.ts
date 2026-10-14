import { test, expect, type Page } from "@playwright/test";

// Runs against the real stack, so uploads go through nginx: a file the import takes must reach
// the API whatever nginx's 1m limit elsewhere (deploy/nginx/default.conf.template), and one over
// the import's 5 MB limit is refused in the browser before it is sent. Invented bytes only.
const MB = 1024 * 1024;
const XLSX =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
// Specs run in Node, but tsconfig.json carries no Node types: declare the one global used here.
declare const Buffer: { alloc(size: number, fill: number): Uint8Array };
const junk = (bytes: number) => Buffer.alloc(bytes, 0x61);

async function openUpload(page: Page) {
  await page.goto("/expenses/import");
  // The pointer starts at the page's corner, over the nav rail, which opens on hover and then
  // covers this button: press it from the keyboard so the rail can't take the click.
  await page.getByRole("button", { name: "Start import" }).press("Enter");
  return page.getByLabel("Spreadsheet (.xlsx or .csv)");
}

test("a 2 MB file reaches the API through nginx and gets its plain message", async ({
  page,
}) => {
  const input = await openUpload(page);
  const answered = page.waitForResponse((r) =>
    r.url().endsWith("/api/v1/expenses/import/preview"),
  );
  await input.setInputFiles({
    name: "big.xlsx",
    mimeType: XLSX,
    buffer: junk(2 * MB),
  });
  expect((await answered).status()).toBe(422);
  await expect(page.getByText(/Couldn't read this file/)).toBeVisible();
});

test("a file over 5 MB is refused in the browser, before any upload", async ({
  page,
}) => {
  const input = await openUpload(page);
  let uploaded = false;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/v1/expenses/import/preview")) uploaded = true;
  });
  await input.setInputFiles({
    name: "huge.xlsx",
    mimeType: XLSX,
    buffer: junk(6 * MB),
  });
  await expect(
    page.getByText(/The file is 6 MB, and the import takes files up to 5 MB\./),
  ).toBeVisible();
  expect(uploaded).toBe(false);
});
