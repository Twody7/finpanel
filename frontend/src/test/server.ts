import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import {
  CATEGORIES,
  counts,
  page,
  summary,
  year,
} from "@/features/expenses/fixtures";
import { backupStatus } from "@/features/backup/fixtures";
import { emptyNetWorth } from "@/features/networth/fixtures";
import {
  currentFixture,
  everydayFixture,
  planFixture,
  settingsFixture,
} from "@/features/plan/fixtures";

export const problem = (status: number, type: string, detail = "") =>
  HttpResponse.json(
    {
      type: `https://finpanel.dev/problems/${type}`,
      title: type,
      status,
      detail,
    },
    { status },
  );

export const handlers = [
  // The api process answering (the restore reads it before sending; the restarting page polls it).
  http.get("/api/v1/ready", () =>
    HttpResponse.json({
      status: "ok",
      database: "ok",
      version: "test",
      boot_id: "b0",
    }),
  ),
  http.get("/api/v1/setup/status", () =>
    HttpResponse.json({
      needs_bootstrap: false,
      setup_completed: true,
      bootstrap_token_required: true,
    }),
  ),
  http.get("/api/v1/auth/session", () => problem(401, "unauthorized")),
  // Harmless default so tabs that unconditionally read the settings schema (e.g. the
  // SecurityTab timeouts card) don't hit an unhandled request in tests focused elsewhere;
  // tests that care about specific settings override this with server.use().
  http.get("/api/v1/settings/schema", () => HttpResponse.json([])),
  // Anything that formats a date reads the household's locale (useLocale); this keeps tests
  // focused elsewhere from hitting an unhandled request.
  http.get("/api/v1/household", () =>
    HttpResponse.json({
      id: "h",
      name: "My household",
      base_currency: "EUR",
      locale: "en-GB",
      number_format: "auto",
      setup_completed: true,
      setup_progress: {},
    }),
  ),
  // The Household card (and the wizard's People step) list who signs in: you alone.
  http.get("/api/v1/household/people", () =>
    HttpResponse.json([
      {
        id: "1",
        username: "first.person",
        last_login_at: null,
        you: true,
        setup_until: null,
        expired: false,
      },
    ]),
  ),
  // No trackers, unless a test says otherwise.
  http.get("/api/v1/trackers", () => HttpResponse.json([])),
  // Children's savings off, with no children, unless a test says otherwise.
  http.get("/api/v1/household/children", () =>
    HttpResponse.json({ enabled: false, children: [] }),
  ),
  // Ditto for the Enable Banking public key: no key stored by default.
  http.get("/api/v1/settings/enable-banking/certificate", () =>
    problem(404, "not_found"),
  ),
  // Operator-provided key by default: nothing to reveal in the wizard's Encryption step.
  http.get("/api/v1/setup/encryption-key", () =>
    HttpResponse.json({ source: "env", acknowledged: false, key: null }),
  ),
  http.post("/api/v1/setup/encryption-key/ack", () =>
    HttpResponse.json({ source: "env", acknowledged: true, key: null }),
  ),
  // The wizard saves its progress after every step; tests that inspect it override this.
  http.put("/api/v1/setup/progress", async ({ request }) =>
    HttpResponse.json({
      id: "h",
      name: "My household",
      base_currency: "EUR",
      locale: "en-GB",
      number_format: "auto",
      setup_completed: false,
      setup_progress: ((await request.json()) as { steps: unknown }).steps,
    }),
  ),
  // No connection tests registered by default; tests that care override this.
  http.get("/api/v1/settings/probes", () => HttpResponse.json({ groups: [] })),
  // The server-built callback URL shown in the Enable Banking guide.
  http.get("/api/v1/banking/callback-url", () =>
    HttpResponse.json({
      url: "https://finpanel.example/api/v1/banking/callback",
    }),
  ),
  // Harmless defaults so tests focused elsewhere don't hit an unhandled request when the
  // Accounts tab's queries run.
  http.get("/api/v1/accounts", () => HttpResponse.json([])),
  http.get("/api/v1/transactions", () => HttpResponse.json(page([]))),
  http.get("/api/v1/transactions/counts", () => HttpResponse.json(counts())),
  http.get("/api/v1/expenses/summary", () => HttpResponse.json(summary())),
  http.get("/api/v1/expenses/year", () => HttpResponse.json(year())),
  http.put("/api/v1/transactions/:id/month", () =>
    HttpResponse.json({
      previous: [],
      rule: null,
      applied: 0,
      shortlist: [],
      suggested_rule: null,
    }),
  ),
  http.get("/api/v1/rules", () => HttpResponse.json([])),
  http.get("/api/v1/rules/bills", () => HttpResponse.json([])),
  http.get("/api/v1/categories", () => HttpResponse.json(CATEGORIES)),
  http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
  // Monthly plan defaults, so Home and Admin never hit an unhandled request. `current` and
  // `settings` come before `:month`, which would otherwise swallow them.
  http.get("/api/v1/plan/current", () =>
    HttpResponse.json(currentFixture({ configured: false, status: "ready" })),
  ),
  http.get("/api/v1/plan/everyday", () =>
    HttpResponse.json(
      everydayFixture({
        accounts: 0,
        account_ids: [],
        total: "0",
        buffers: "0",
        after_buffers: "0",
      }),
    ),
  ),
  http.get("/api/v1/plan/settings", () => HttpResponse.json(settingsFixture())),
  http.get("/api/v1/plan/:month", ({ params }) =>
    HttpResponse.json(planFixture({ month: String(params.month) })),
  ),
  // Google Drive not set up by default; tests that care override this.
  http.get("/api/v1/integrations/google-drive/status", () =>
    HttpResponse.json({
      configured: false,
      connected: false,
      email: null,
      folder_name: null,
      folder_url: null,
      connected_at: null,
    }),
  ),
  // No buys or sales yet: the Children page's Recent activity reads these.
  http.get("/api/v1/investments/entries/recent", () =>
    HttpResponse.json({ items: [], next: null }),
  ),
  // An empty household's investments, so anything mounting /investments (or reading its
  // figures) never hits an unhandled request; tests that care override this.
  http.get("/api/v1/investments/overview", () =>
    HttpResponse.json({
      currency: "EUR",
      prices_as_of: null,
      stale: 0,
      unpriced: 0,
      worth: "0.00",
      last_30_days: null,
      since_year: null,
      split: [],
      by_sector: [],
      sectors_pending: false,
      groups: [],
      owned_accounts: [],
      accounts: [],
      exchanges: [],
      next_refresh_allowed_at: null,
    }),
  ),
  // An empty household's net worth, so anything reading it (the page, Home) never hits an
  // unhandled request; tests that care override these.
  http.get("/api/v1/networth", () => HttpResponse.json(emptyNetWorth())),
  http.get("/api/v1/networth/history", () => HttpResponse.json([])),
  http.get("/api/v1/networth/items", () => HttpResponse.json([])),
  http.get("/api/v1/networth/items/:id/values", () => HttpResponse.json([])),
  // No utilities, and every typed reading saved, unless a test says otherwise.
  http.get("/api/v1/utilities", () =>
    HttpResponse.json({
      currency: "EUR",
      year: 2026,
      years: [2026],
      current_month: "2026-11",
      utilities: [],
    }),
  ),
  http.put(
    "/api/v1/utilities/:id/months/:month",
    () => new HttpResponse(null, { status: 204 }),
  ),
  // Guided tours' two writes. A session payload without `tours` reads as `off: true`, so a
  // page test with an old fixture sees no tour; a test that needs one sends `tours` itself,
  // as `{ seen: [], off: false }`.
  http.put("/api/v1/auth/tours/:tourId", ({ params }) =>
    HttpResponse.json({ seen: [params.tourId], off: false }),
  ),
  http.put("/api/v1/auth/tours", async ({ request }) => {
    const { off } = (await request.json()) as { off: boolean };
    return HttpResponse.json({ seen: [], off });
  }),
  // The bell reads the backup status on every page: nothing to report by default.
  http.get("/api/v1/backup/status", () => HttpResponse.json(backupStatus())),
];
export const server = setupServer(...handlers);
export { http, HttpResponse };
