import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HomePage } from "./HomePage";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const household = (setup_progress: Record<string, string>) =>
  http.get("/api/v1/household", () =>
    HttpResponse.json({
      id: "h",
      name: "My household",
      base_currency: "EUR",
      locale: "en-GB",
      number_format: "auto",
      setup_completed: true,
      setup_progress,
    }),
  );

test("has an h1 and no <main> of its own (Layout owns the landmark)", async () => {
  server.use(household({}));
  const { container } = render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
  expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  expect(container.querySelector("main")).toBeNull();
});

test("offers the steps skipped during setup as a way back in", async () => {
  server.use(
    household({
      household: "done",
      integrations: "skipped",
      categories: "skipped",
    }),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <HomePage />
    </TestProviders>,
  );
  // Setup used to end on a dead end that never mentioned what had been skipped.
  expect(await screen.findByText(/finish setting up/i)).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /^household$/i }),
  ).not.toBeInTheDocument();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: /^integrations$/i }));
  expect(navigate).toHaveBeenCalledWith({ to: "/admin/integrations" });
});

test("says nothing about setup when nothing was skipped", async () => {
  server.use(
    household({ household: "done", categories: "done" }),
    // An account already exists, so the new "connect your bank" nudge (added for
    // households with zero accounts) does not reintroduce the finish-setup card here.
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([
        {
          id: "a1",
          kind: "manual",
          connection_id: null,
          aspsp_name: null,
          display_name: "Cash",
          provider_name: null,
          product: null,
          iban_tail: null,
          currency: "EUR",
          manual_kind: "cash",
          include_in_totals: true,
          sync_interval_hours: 6,
          history_days: 90,
          last_synced_at: null,
          last_sync_status: null,
          last_sync_error: null,
          archived_at: null,
          transaction_count: 0,
          balance: null,
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
  // Waiting on the account itself (rendered by BalancesCard only once its query has
  // settled) rather than a generic placeholder proves the *settled* state was checked, not
  // a transient pre-fetch render that happens to say the same thing.
  expect(await screen.findByText("Cash")).toBeInTheDocument();
  expect(screen.queryByText(/finish setting up/i)).not.toBeInTheDocument();
});

test("a household with no accounts sees BalancesCard's own empty state, not a generic one", async () => {
  server.use(
    household({ household: "done", categories: "done" }),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
  );
  render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
  // BalancesCard's empty state names what's missing and where to fix it; the old generic
  // "Welcome to finpanel" placeholder said neither and is gone.
  expect(await screen.findByText(/no accounts yet/i)).toBeInTheDocument();
  expect(screen.queryByText(/welcome to finpanel/i)).not.toBeInTheDocument();
});
