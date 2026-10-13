import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { ManageAccountDialog } from "./ManageAccountDialog";

const manual = {
  id: "m1",
  kind: "manual",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: "Cash at a broker",
  provider_name: null,
  product: null,
  iban_tail: null,
  currency: "USD",
  manual_kind: "broker_cash",
  include_in_totals: true,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: null,
  last_sync_status: null,
  last_sync_error: null,
  archived_at: null,
  transaction_count: 0,
  balance: {
    amount: "5120.0000",
    currency: "USD",
    balance_type: "manual",
    reference_date: null,
    source: "manual",
    captured_at: "2026-09-14T10:00:00Z",
  },
};

const bank = {
  ...manual,
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Mock ASPSP",
  connection_status: "active",
  display_name: "Current account",
  iban_tail: "4821",
  currency: "EUR",
  manual_kind: null,
  transaction_count: 1204,
  last_synced_at: "2026-09-14T11:56:00Z",
  last_sync_status: "ok",
  balance: {
    ...manual.balance,
    currency: "EUR",
    balance_type: "CLBD",
    source: "provider",
  },
};

test("a manual balance needs an explicit save and shows what it replaces", async () => {
  const puts: unknown[] = [];
  server.use(
    http.put("/api/v1/accounts/:id/balance", async ({ request }) => {
      puts.push(await request.json());
      return HttpResponse.json({ ...manual.balance, amount: "5200.5000" });
    }),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });

  // The value being replaced stays in view while editing.
  expect(screen.getByText(/5,120\.00/)).toBeInTheDocument();

  const field = screen.getByLabelText(/balance/i);
  await user.clear(field);
  await user.type(field, "5200.50");
  await user.tab();
  // Money is never committed on blur. A mistyped category name is an annoyance; a mistyped
  // balance silently becomes the household's net worth.
  expect(puts).toHaveLength(0);

  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(puts).toEqual([{ amount: "5200.50" }]);
});

test("a failed balance save says so instead of leaving the dialog silent", async () => {
  server.use(
    http.put("/api/v1/accounts/:id/balance", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/bad-request",
          title: "x",
          status: 400,
          detail: "That amount could not be saved.",
        },
        { status: 400 },
      ),
    ),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });

  const field = screen.getByLabelText(/balance/i);
  await user.clear(field);
  await user.type(field, "5200.50");
  await user.click(screen.getByRole("button", { name: /^save$/i }));

  // Without an onError toast, the dialog stays open with nothing said, and the household
  // believes their net worth was updated when it was not.
  expect(await screen.findByText(/could not be saved/i)).toBeInTheDocument();
});

test("the sync interval is a choice between safe presets, not a free number", async () => {
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const interval = screen.getByLabelText(/how often/i) as HTMLSelectElement;
  expect(interval.tagName).toBe("SELECT");
  expect([...interval.options].map((o) => o.value)).toEqual(["6", "12", "24"]);
  // PSD2 lets a bank force re-authentication after about four unattended fetches a day, so
  // an hourly option would be a dial whose only effect is to manufacture rate limits.
  expect(
    screen.queryByRole("spinbutton", { name: /how often/i }),
  ).not.toBeInTheDocument();
});

test("history depth says it only matters on the first sync", async () => {
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  // The hint is now actually announced, thanks to the Input's own accessible-description fix.
  expect(screen.getByLabelText(/how far back/i)).toHaveAccessibleDescription(
    /first time/i,
  );
});

test("a manual account offers no sync settings at all", async () => {
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  expect(screen.queryByLabelText(/how often/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sync/i }),
  ).not.toBeInTheDocument();
});

test("archiving confirms first and says what survives", async () => {
  let archived = false;
  server.use(
    http.post("/api/v1/accounts/:id/archive", () => {
      archived = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  await user.click(screen.getByRole("button", { name: /^archive$/i }));
  // The consequence is stated before the irreversible-looking action.
  expect(screen.getByText(/history/i)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^archive account$/i }));
  await vi.waitFor(() => expect(archived).toBe(true));
});

test("Sync now in the dialog hands its run to the same tracking as the row's button", async () => {
  server.use(
    http.post("/api/v1/accounts/:id/sync", () =>
      HttpResponse.json(
        {
          id: "run9",
          job_name: "banking.sync_accounts",
          status: "queued",
          created_at: "2026-09-14T12:00:00Z",
          started_at: null,
          finished_at: null,
          error: null,
          metadata: {},
          payload: { account_id: bank.id },
        },
        { status: 202 },
      ),
    ),
  );
  const onSyncStarted = vi.fn();
  render(
    <ManageAccountDialog
      account={bank}
      onClose={() => {}}
      onSyncStarted={onSyncStarted}
    />,
    { wrapper: TestProviders },
  );
  // Without this the row never showed "Syncing…" or a result for a dialog-started sync.
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: /sync .*now|sync now/i }));
  await vi.waitFor(() =>
    expect(onSyncStarted).toHaveBeenCalledWith(
      bank.id,
      "run9",
      bank.display_name,
    ),
  );
});

test("with Hide amounts on, the balance being replaced says hidden instead", () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
      wrapper: TestProviders,
    });
    expect(screen.getByText("Currently hidden")).toBeInTheDocument();
    expect(screen.queryByText(/5,120\.00/)).not.toBeInTheDocument();
  } finally {
    localStorage.removeItem("finpanel.hideAmounts");
  }
});

test("the footer offers Archive, Delete and Close, and Delete opens its own dialog", async () => {
  server.use(
    http.get("/api/v1/accounts/:id/deletion", ({ params }) =>
      HttpResponse.json({
        account_id: params.id,
        display_name: "x",
        items: [{ key: "transactions", count: 2 }],
      }),
    ),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  expect(
    screen.getByRole("button", { name: /^archive$/i }),
  ).toBeInTheDocument();
  expect(
    screen.getAllByRole("button", { name: /^close$/i }).length,
  ).toBeGreaterThan(0);
  await user.click(screen.getByRole("button", { name: /^delete$/i }));
  expect(
    await screen.findByRole("dialog", { name: "Delete Current account?" }),
  ).toBeInTheDocument();
});

test("an account on a disconnected connection hides sync settings and says why", () => {
  render(
    <ManageAccountDialog
      account={{ ...bank, connection_status: "revoked" }}
      onClose={() => {}}
    />,
    { wrapper: TestProviders },
  );
  expect(screen.queryByLabelText(/how often/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/how far back/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sync/i }),
  ).not.toBeInTheDocument();
  expect(screen.getByText(/1204 transactions synced/i)).toBeInTheDocument();
  expect(
    screen.getByText(
      "Disconnected from Mock ASPSP. Reconnect from its card to sync again.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^archive$/i }),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^delete$/i })).toBeInTheDocument();
});

test("the manual balance field shows two decimals, and Save waits for a real change", async () => {
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByLabelText(/balance/i);
  // "5120.0000" from the API, shown as an amount, not as stored.
  expect(field).toHaveValue("5120.00");
  const save = screen.getByRole("button", { name: /^save$/i });
  expect(save).toBeDisabled();
  await user.type(field, "5");
  expect(save).toBeEnabled();
});

test("a balance with more than two decimals is shown whole, so an edit never shortens it", () => {
  render(
    <ManageAccountDialog
      account={{ ...manual, balance: { ...manual.balance, amount: "0.1234" } }}
      onClose={() => {}}
    />,
    { wrapper: TestProviders },
  );
  expect(screen.getByLabelText(/balance/i)).toHaveValue("0.1234");
  expect(screen.getByRole("button", { name: /^save$/i })).toBeDisabled();
});
