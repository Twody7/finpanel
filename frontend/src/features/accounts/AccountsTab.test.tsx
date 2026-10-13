import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsTab } from "./AccountsTab";

const configured = [
  { key: "enable_banking.app_id", is_set: true, value: "app-123" },
];

const archivedAccount = {
  id: "arch-1",
  kind: "manual",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: "Old savings",
  provider_name: null,
  product: null,
  iban_tail: null,
  currency: "EUR",
  manual_kind: "cash",
  include_in_totals: true,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: null,
  last_sync_status: null,
  last_sync_error: null,
  archived_at: "2026-09-01T00:00:00Z",
  transaction_count: 0,
  balance: null,
};

const activeManualAccount = {
  ...archivedAccount,
  id: "m1",
  display_name: "Everyday cash",
  archived_at: null,
};

/** Routes `GET /accounts` to the archived list only when `include_archived=true` is set,
 * matching how `useArchivedAccounts` (in `useAccounts.ts`) issues that request. */
function accountsHandler(active: unknown[], archived: unknown[]) {
  return http.get("/api/v1/accounts", ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json(
      url.searchParams.get("include_archived") === "true" ? archived : active,
    );
  });
}

// AccountsTab now reads and strips ?connected=/?banking_error= via useReturnFromBank, which
// calls TanStack Router's useSearch/useNavigate directly (mirroring AdminPage's own use of
// the real hooks). Those throw outside a router, so this single-route router stands in for
// the app's real one — TestProviders alone has no router context.
function show() {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <AccountsTab />
      </TestProviders>
    ),
  });
  const router = createRouter({ routeTree: rootRoute });
  render(<RouterProvider router={router} />);
}

test("tells the operator to set up Enable Banking before anything else", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json([])),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
  );
  show();
  expect(
    await screen.findByRole("heading", { name: /connect your bank accounts/i }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /set up enable banking/i }),
  ).toBeInTheDocument();
  // Offering a bank picker that cannot work is worse than not offering it.
  expect(
    screen.queryByRole("button", { name: /^connect a bank$/i }),
  ).not.toBeInTheDocument();
});

test("offers connecting once Enable Banking is configured", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
  );
  show();
  expect(
    await screen.findByRole("button", { name: /connect a bank/i }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /add manually/i }),
  ).toBeInTheDocument();
});

test("an all-archived household can still reach Restore: the disclosure is not gated on having an active account", async () => {
  let archived = [archivedAccount];
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    // Defined inline (not through the `accountsHandler` helper) so this closes over the
    // mutable `archived` binding itself, and sees the restore below update it in place.
    http.get("/api/v1/accounts", ({ request }) => {
      const url = new URL(request.url);
      return HttpResponse.json(
        url.searchParams.get("include_archived") === "true" ? archived : [],
      );
    }),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    http.post("/api/v1/accounts/:id/restore", ({ params }) => {
      archived = archived.filter((a) => a.id !== params.id);
      return HttpResponse.json({ ...archivedAccount, archived_at: null });
    }),
  );
  show();

  // The empty state still shows: there is no active account.
  expect(
    await screen.findByRole("heading", { name: /no active accounts/i }),
  ).toBeInTheDocument();

  // ...but the archived disclosure is reachable right alongside it, not hidden behind a
  // list that never mounts.
  const disclosureSummary = await screen.findByText(/1 archived account/i);
  const section = disclosureSummary.closest("details")!;
  const user = userEvent.setup();
  await user.click(disclosureSummary);
  expect(within(section).getByText("Old savings")).toBeInTheDocument();

  const restoreButton = within(section).getByRole("button", {
    name: /restore old savings/i,
  });
  await user.click(restoreButton);

  // Restoring actually works: the archived list empties out and the disclosure goes away.
  await screen.findByRole("heading", { name: /no active accounts/i });
  expect(screen.queryByText(/archived account/i)).not.toBeInTheDocument();
});

test("the archived disclosure still appears when active accounts exist", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    accountsHandler([activeManualAccount], [archivedAccount]),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
  );
  show();

  expect(await screen.findByDisplayValue("Everyday cash")).toBeInTheDocument();
  expect(await screen.findByText(/1 archived account/i)).toBeInTheDocument();
});

const emptyImpact = http.get("/api/v1/accounts/:id/deletion", ({ params }) =>
  HttpResponse.json({
    account_id: params.id,
    display_name: "x",
    items: [{ key: "transactions", count: 4 }],
  }),
);

test("each archived row offers Delete before Restore, and its dialog has no Archive instead", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    accountsHandler([activeManualAccount], [archivedAccount]),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    emptyImpact,
  );
  show();
  const user = userEvent.setup();
  await user.click(await screen.findByText(/1 archived account/i));
  const row = screen.getByText("Old savings").closest("li")!;
  const buttons = within(row).getAllByRole("button");
  expect(
    buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent),
  ).toEqual(["Delete Old savings", "Restore Old savings"]);
  await user.click(buttons[0]!);
  expect(
    await screen.findByRole("dialog", { name: "Delete Old savings?" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /archive instead/i }),
  ).not.toBeInTheDocument();
});

test("deleting from Manage closes both dialogs, announces it and moves focus to the heading", async () => {
  let accounts = [activeManualAccount];
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    http.get("/api/v1/accounts", () => HttpResponse.json(accounts)),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    emptyImpact,
    http.delete("/api/v1/accounts/:id", () => {
      accounts = [];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  show();
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Settings for Everyday cash" }),
  );
  await user.click(screen.getByRole("button", { name: /^delete$/i }));
  await screen.findByText("4 transactions");
  await user.type(
    screen.getByRole("textbox", { name: /type .* to confirm/i }),
    "everyday cash",
  );
  await user.click(screen.getByRole("button", { name: /^delete account$/i }));

  expect(await screen.findByText("Everyday cash deleted")).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Accounts" })).toHaveFocus(),
  );
});

test("a disconnected bank with no accounts left and nothing else shows the empty state", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json([
        {
          id: "c1",
          aspsp_name: "Example Bank",
          aspsp_country: "PT",
          status: "revoked",
          valid_until: null,
          authorized_at: "2026-09-14T10:00:00Z",
          account_count: 0,
          last_error: null,
        },
      ]),
    ),
  );
  show();
  expect(
    await screen.findByRole("heading", { name: /no active accounts/i }),
  ).toBeInTheDocument();
});
