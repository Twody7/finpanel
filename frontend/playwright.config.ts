import { defineConfig, devices } from "@playwright/test";

// Playwright runs spec files across workers in parallel, but every spec needs an
// authenticated session and `setup-and-login.spec.ts` is what bootstraps the instance
// (creates the admin account, enrols TOTP, logs in). Rather than have `accounts.spec.ts`
// silently depend on running after it, that dependency is made explicit here: a `setup`
// project runs `setup-and-login.spec.ts` alone and saves the authenticated browser state,
// and the `chromium` project (every other spec) declares a hard dependency on it and reuses
// that saved state instead of logging in again. Playwright refuses to start a dependent
// project's tests if its dependency failed, so a broken bootstrap fails loudly instead of
// leaving the accounts spec to fail confusingly against an unconfigured instance.
const STORAGE_STATE = "e2e/user-storage-state.json";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8080",
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  reporter: [["list"], ["html", { open: "never" }]],
  projects: [
    {
      name: "setup",
      testMatch: "setup-and-login.spec.ts",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium",
      testIgnore: [
        "setup-and-login.spec.ts",
        "monthly-plan.spec.ts",
        "expenses.spec.ts",
        "networth.spec.ts",
        "investments.spec.ts",
        "utilities.spec.ts",
        "trackers.spec.ts",
        "tours.spec.ts",
        // Restores over the shared instance: its own project below, run last by e2e.sh.
        "restore.spec.ts",
        // `make screenshots` captures, on their own demo stack (playwright.shots.config.ts).
        "shots/**",
      ],
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // Adds EUR accounts to the one shared instance, which would change the totals
    // `accounts.spec.ts` asserts on Home if the two ran side by side, so it runs after it.
    {
      name: "plan",
      testMatch: "monthly-plan.spec.ts",
      dependencies: ["chromium"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // Adds an EUR cash account and entries to the shared instance, so it runs after the
    // specs that assert on accounts and on the monthly plan's figures.
    {
      name: "expenses",
      testMatch: "expenses.spec.ts",
      dependencies: ["plan"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // Asserts on the difference a thing owned makes to Total and Liquid, so it runs once the
    // specs that add accounts and entries are done, and before investments' buy (whose cash
    // and holding would move the figures under it). It deletes what it adds.
    {
      name: "networth",
      testMatch: "networth.spec.ts",
      dependencies: ["expenses"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // Adds a broker account and a holding to the shared instance, which puts an Investments
    // figure on Home, so it runs after every spec that asserts on Home or on accounts.
    {
      name: "investments",
      testMatch: "investments.spec.ts",
      dependencies: ["networth"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // Adds a cash account and an entry by hand, which would move the cash figures that
    // specs asserting on Home or Investments read, so it runs after all of them. It asserts
    // on nothing but its own category.
    {
      name: "utilities",
      testMatch: "utilities.spec.ts",
      dependencies: ["investments"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // Adds a cash account, a household category and a tracker with entries to the shared
    // instance, and turns a tracker's spending on in Expenses: it runs after every spec that
    // asserts on accounts, Home or Expenses' figures.
    {
      name: "trackers",
      testMatch: "trackers.spec.ts",
      dependencies: ["utilities"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // Turns tours on for the shared person (and off again), which would put an overlay over
    // any spec running beside it: it runs after all of them.
    {
      name: "tours",
      testMatch: "tours.spec.ts",
      dependencies: ["trackers"],
      use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
    },
    // The fresh-install restore: ./scripts/e2e.sh runs it on its own (`--project restore`),
    // after the other specs and after taking a backup and removing the login. Defined only
    // then, so a plain `playwright test` never restores over the shared instance.
    ...(process.env.E2E_RESTORE_BACKUP
      ? [
          {
            name: "restore",
            testMatch: "restore.spec.ts",
            timeout: 600_000,
            use: { ...devices["Desktop Chrome"], storageState: STORAGE_STATE },
            metadata: {
              backup: process.env.E2E_RESTORE_BACKUP,
              key: process.env.E2E_RESTORE_KEY,
            },
          },
        ]
      : []),
  ],
});
