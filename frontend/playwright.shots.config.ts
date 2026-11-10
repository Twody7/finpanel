import { defineConfig, devices } from "@playwright/test";

// `make screenshots` only (scripts/screenshots.sh): captures the README's, the docs' and the
// Enable Banking guide's own finpanel images from the throwaway demo stack that script seeds
// (scripts/demo/seed.py). A config of its own, so neither `make e2e`, ./scripts/e2e.sh nor
// CI's e2e job - which all run playwright.config.ts, whose projects ignore e2e/shots/ -
// ever runs it. The specs write PNGs and videos to e2e/shots/.out/; e2e/shots/encode.mjs turns
// them into the committed WebP and GIF files.
export default defineConfig({
  testDir: "e2e/shots",
  // Each spec builds on the one before (the guide's progress, then the plan's Confirm).
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  retries: 0,
  outputDir: "test-results/shots",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8082",
    trace: "retain-on-failure",
  },
  reporter: [["list"]],
  projects: [
    {
      name: "shots",
      use: { ...devices["Desktop Chrome"] },
      // The demo's authenticator secret (seed.py's `setup` prints it): e2e/shots signs in with it.
      metadata: { totpSecret: process.env.DEMO_TOTP_SECRET },
    },
  ],
});
