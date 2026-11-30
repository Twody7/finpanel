import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import type { PlanAccount } from "@/features/plan/api";
import { planAccountFixture, settingsFixture } from "@/features/plan/fixtures";
import { tracker } from "@/features/trackers/fixtures";
import { ManageAccountDialog } from "./ManageAccountDialog";
import { resetRoleWrites } from "./roleWrites";

afterEach(resetRoleWrites);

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
  in_expenses: true,
  owner_child_id: null,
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

test("a bank account's dialog has no Sync now: syncing is the page's Sync all", () => {
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  expect(screen.getByLabelText(/how often/i)).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sync/i }),
  ).not.toBeInTheDocument();
});

test("with Hide amounts on, the balance being replaced says hidden instead", () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
      wrapper: TestProviders,
    });
    expect(
      screen.getByText(
        "Currently hidden. Set it to what Cash at a broker shows.",
      ),
    ).toBeInTheDocument();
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
  // Both look like buttons; neither is red (the red one is inside Delete's own dialog).
  for (const name of [/^archive$/i, /^delete$/i]) {
    const button = screen.getByRole("button", { name });
    expect(button).toHaveClass("border-border-strong");
    expect(button).not.toHaveClass("bg-danger");
  }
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

test("the balance field is the shared one: its currency in the label, and a typo caught on blur and on Save", async () => {
  const puts: unknown[] = [];
  server.use(
    http.put("/api/v1/accounts/:id/balance", async ({ request }) => {
      puts.push(await request.json());
      return HttpResponse.json(manual.balance);
    }),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByLabelText("Balance in USD");
  expect(field).toHaveAccessibleDescription(
    "Currently $5,120.00. Set it to what Cash at a broker shows.",
  );
  await user.clear(field);
  await user.type(field, "5,200.50");
  await user.tab();
  const problem = "Enter the balance as a number, like 3685.50.";
  expect(field).toHaveAccessibleDescription(problem);
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(puts).toHaveLength(0);
  // A comma before exactly three digits is a thousands separator, not a decimal comma:
  // "3,685" is refused rather than saved as 3.685.
  await user.clear(field);
  await user.type(field, "3,685");
  await user.tab();
  expect(field).toHaveAccessibleDescription(problem);
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(puts).toHaveLength(0);
  // Editing clears the error; a decimal comma is a decimal point.
  await user.clear(field);
  expect(screen.queryByText(problem)).not.toBeInTheDocument();
  await user.type(field, "5200,50");
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(puts).toEqual([{ amount: "5200.50" }]);
});

test("a pt-PT household's point before three digits is a thousand, never a fraction", async () => {
  // The mirror of "3,685" in English: "1.234" means one thousand two hundred and thirty-four
  // to a Portuguese household, so it is refused rather than saved as 1.234 (M11).
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "pt-PT",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
      }),
    ),
  );
  const puts: unknown[] = [];
  server.use(
    http.put("/api/v1/accounts/:id/balance", async ({ request }) => {
      puts.push(await request.json());
      return HttpResponse.json(manual.balance);
    }),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByLabelText("Balance in USD");
  // Once the household (and its locale) has loaded.
  await waitFor(() =>
    expect(field).toHaveAccessibleDescription(/Currently .*5.?120,00/),
  );
  const problem = "Enter the balance as a number, like 3685.50.";
  await user.clear(field);
  await user.type(field, "1.234");
  await user.tab();
  expect(field).toHaveAccessibleDescription(problem);
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(puts).toHaveLength(0);
  // Its decimal comma takes up to four decimals; a point before four digits is a decimal.
  await user.clear(field);
  await user.type(field, "1,234");
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  await waitFor(() => expect(puts).toEqual([{ amount: "1.234" }]));
});

test.each([
  ["pt-PT", "12,345"],
  ["en-GB", "12.345"],
])(
  "a %s household's own prefill of 12.3450 is accepted untouched",
  async (locale, shown) => {
    server.use(
      http.get("/api/v1/household", () =>
        HttpResponse.json({
          id: "h",
          name: "My household",
          base_currency: "EUR",
          locale,
          number_format: "auto",
          setup_completed: true,
          setup_progress: {},
        }),
      ),
    );
    const puts: unknown[] = [];
    server.use(
      http.put("/api/v1/accounts/:id/balance", async ({ request }) => {
        puts.push(await request.json());
        return HttpResponse.json(manual.balance);
      }),
    );
    const user = userEvent.setup();
    render(
      <ManageAccountDialog
        account={{
          ...manual,
          balance: { ...manual.balance, amount: "12.3450" },
        }}
        onClose={() => {}}
      />,
      { wrapper: TestProviders },
    );
    const field = screen.getByLabelText("Balance in USD");
    await waitFor(() => expect(field).toHaveValue(shown));
    const save = screen.getByRole("button", { name: /^save$/i });
    // Untouched, it is no change, and leaving it is no error.
    expect(save).toBeDisabled();
    await user.click(field);
    await user.tab();
    expect(field).not.toHaveAccessibleDescription(/Enter the balance/);
    // A trailing zero is a real edit that keeps the exact stored decimal.
    await user.type(field, "0");
    await user.click(save);
    await waitFor(() => expect(puts).toEqual([{ amount: "12.3450" }]));
  },
);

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

// --- Monthly plan and Expenses -------------------------------------------------------------

/** The plan's settings listing `accounts`, plus how many times they were read. */
function planLists(accounts: PlanAccount[]) {
  const reads = { count: 0 };
  server.use(
    http.get("/api/v1/plan/settings", () => {
      reads.count += 1;
      return HttpResponse.json(settingsFixture({ accounts }));
    }),
  );
  return reads;
}

test("a role chosen is saved on leaving the select, and the switch below follows what the server did", async () => {
  let shown = false;
  let role: PlanAccount = planAccountFixture({
    account_id: "a1",
    display_name: "Current account",
    kind: "bank",
    role: "savings",
    share: "30.00",
  });
  const puts: unknown[] = [];
  const patches: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(settingsFixture({ accounts: [role] })),
    ),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([{ ...bank, in_expenses: shown }]),
    ),
    http.put("/api/v1/plan/settings/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { role: "everyday" };
      puts.push(body);
      role = { ...role, role: body.role, buffer: "0.0000", share: null };
      shown = true; // what the server does when an everyday role is set
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { in_expenses: boolean };
      patches.push(body);
      shown = body.in_expenses;
      return HttpResponse.json({ ...bank, in_expenses: shown });
    }),
  );
  const user = userEvent.setup();
  render(
    <ManageAccountDialog
      account={{ ...bank, in_expenses: false }}
      onClose={() => {}}
    />,
    { wrapper: TestProviders },
  );
  const toggle = screen.getByRole("switch", { name: /show in expenses/i });
  await waitFor(() => expect(toggle).not.toBeChecked());
  await user.selectOptions(
    await screen.findByRole("combobox", { name: /^role$/i }),
    "everyday",
  );
  await user.tab();
  await waitFor(() => expect(puts).toEqual([{ role: "everyday" }]));
  expect(
    await screen.findByText("Current account is now Everyday"),
  ).toBeInTheDocument();
  await waitFor(() => expect(toggle).toBeChecked());
  expect(
    screen.getByRole("link", { name: "Set its buffer in Monthly plan" }),
  ).toHaveAttribute("href", "/admin/plan");
  await user.click(toggle);
  expect(patches).toEqual([{ in_expenses: false }]);
  await waitFor(() => expect(toggle).not.toBeChecked());
});

test("the section holds exactly a Role select and the Show in Expenses switch", async () => {
  planLists([
    planAccountFixture({
      account_id: "m1",
      role: "savings",
      share: "40.00",
      match_text: "TO BROKER",
    }),
  ]);
  render(
    <ManageAccountDialog
      account={{ ...manual, currency: "EUR" }}
      onClose={() => {}}
    />,
    { wrapper: TestProviders },
  );
  const section = screen.getByRole("region", {
    name: "Monthly plan and Expenses",
  });
  await within(section).findByRole("combobox", { name: /^role$/i });
  expect(within(section).getAllByRole("combobox")).toHaveLength(1);
  expect(within(section).getAllByRole("switch")).toHaveLength(1);
  expect(
    within(section).getByRole("switch", { name: "Show in Expenses" }),
  ).toBeInTheDocument();
  expect(within(section).queryByRole("textbox")).not.toBeInTheDocument();
  expect(within(section).queryByRole("slider")).not.toBeInTheDocument();
  expect(within(section).queryByRole("button")).not.toBeInTheDocument();
  // Wayfinding only: the share itself isn't shown here.
  expect(
    within(section).getByRole("link", {
      name: "Set its share in Monthly plan",
    }),
  ).toBeInTheDocument();
  expect(within(section).queryByText(/40/)).not.toBeInTheDocument();
  expect(within(section).queryByText(/TO BROKER/)).not.toBeInTheDocument();
});

test("the Monthly plan and Expenses section sits between the sync settings and the footer", async () => {
  planLists([planAccountFixture({ account_id: "a1", kind: "bank" })]);
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const heading = screen.getByRole("heading", {
    level: 3,
    name: "Monthly plan and Expenses",
  });
  const sync = screen.getByLabelText(/how far back/i);
  const archive = screen.getByRole("button", { name: /^archive$/i });
  expect(
    sync.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    heading.compareDocumentPosition(archive) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    screen.getByRole("region", { name: "Monthly plan and Expenses" }),
  ).toContainElement(await screen.findByRole("combobox", { name: /^role$/i }));
});

test("a manual account's dialog keeps its one Save, for the balance", async () => {
  planLists([planAccountFixture({ account_id: "m1" })]);
  render(
    <ManageAccountDialog
      account={{ ...manual, currency: "EUR" }}
      onClose={() => {}}
    />,
    { wrapper: TestProviders },
  );
  await screen.findByRole("combobox", { name: /^role$/i });
  expect(screen.getAllByRole("button", { name: /save/i })).toHaveLength(1);
});

test("an account in another currency can't take a role, but still has the switch", async () => {
  planLists([
    planAccountFixture({ account_id: "m1", currency: "USD", eligible: false }),
  ]);
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const role = await screen.findByRole("combobox", { name: /^role$/i });
  expect(role).toBeDisabled();
  expect(role).toHaveAccessibleDescription(/USD.*EUR/);
  expect(
    screen.queryByRole("link", { name: /monthly plan/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("switch", { name: "Show in Expenses" }),
  ).toBeInTheDocument();
});

test("Show in Expenses says what it does, saves at once, and refreshes Expenses and the plan", async () => {
  const reads = planLists([
    planAccountFixture({ account_id: "a1", kind: "bank" }),
  ]);
  const patches: unknown[] = [];
  server.use(
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { in_expenses: boolean };
      patches.push(body);
      return HttpResponse.json({ ...bank, ...body });
    }),
  );
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TestProviders queryClient={qc}>{children}</TestProviders>
    ),
  });
  const toggle = screen.getByRole("switch", { name: "Show in Expenses" });
  expect(toggle).toBeChecked();
  expect(toggle).toHaveAccessibleDescription(
    /^Its entries are listed in Expenses and counted in spending and To categorise\. Its balance isn.t affected\.$/,
  );
  await screen.findByRole("combobox", { name: /^role$/i });
  const before = reads.count;
  await user.click(toggle);
  expect(patches).toEqual([{ in_expenses: false }]);
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["expenses"] }),
  );
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["plan"] });
  // The plan's close card counts what is left to categorise: it is read again.
  await waitFor(() => expect(reads.count).toBeGreaterThan(before));
});

test("an account the plan doesn't list still has the Show in Expenses switch", async () => {
  // The plan's settings list none of this file's accounts.
  let answered!: () => void;
  const read = new Promise<void>((resolve) => (answered = resolve));
  server.use(
    http.get("/api/v1/plan/settings", () => {
      answered();
      return HttpResponse.json(settingsFixture());
    }),
  );
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  expect(
    screen.getByRole("switch", { name: /show in expenses/i }),
  ).toBeChecked();
  await read;
  // Settled: the placeholder is gone, so what follows is about the account, not the loading.
  await waitFor(() =>
    expect(
      screen
        .getByRole("region", { name: "Monthly plan and Expenses" })
        .querySelector(".animate-pulse"),
    ).toBeNull(),
  );
  expect(
    screen.queryByRole("combobox", { name: /^role$/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /save role/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("switch", { name: /show in expenses/i }),
  ).toBeInTheDocument();
});

test("when the plan's settings can't load, it says so with Try again, and the switch still works", async () => {
  let fail = true;
  server.use(
    http.get("/api/v1/plan/settings", () =>
      fail
        ? HttpResponse.json(
            {
              type: "about:blank",
              title: "x",
              status: 500,
              detail: "The plan is unavailable.",
            },
            { status: 500 },
          )
        : HttpResponse.json(
            settingsFixture({
              accounts: [
                planAccountFixture({ account_id: "a1", kind: "bank" }),
              ],
            }),
          ),
    ),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/unavailable/i);
  expect(
    screen.getByRole("switch", { name: "Show in Expenses" }),
  ).toBeInTheDocument();
  fail = false;
  await user.click(screen.getByRole("button", { name: /^try again$/i }));
  expect(
    await screen.findByRole("combobox", { name: /^role$/i }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("while a role saves, Show in Expenses waits for it, then shows what the server set", async () => {
  // A toggle made mid-save would be overwritten by the role's own flip.
  let shown = false;
  let role: PlanAccount = planAccountFixture({
    account_id: "a1",
    display_name: "Current account",
    kind: "bank",
    role: "savings",
    share: "30.00",
  });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const patches: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(settingsFixture({ accounts: [role] })),
    ),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([{ ...bank, in_expenses: shown }]),
    ),
    http.put("/api/v1/plan/settings/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { role: "everyday" };
      await held;
      role = { ...role, role: body.role, buffer: "0.0000", share: null };
      shown = true;
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { in_expenses: boolean };
      patches.push(body);
      shown = body.in_expenses;
      return HttpResponse.json({ ...bank, in_expenses: shown });
    }),
  );
  const user = userEvent.setup();
  render(
    <ManageAccountDialog
      account={{ ...bank, in_expenses: false }}
      onClose={() => {}}
    />,
    { wrapper: TestProviders },
  );
  const toggle = screen.getByRole("switch", { name: /show in expenses/i });
  await waitFor(() => expect(toggle).not.toBeChecked());
  await user.selectOptions(
    await screen.findByRole("combobox", { name: /^role$/i }),
    "everyday",
  );
  expect(toggle).toHaveAttribute("aria-disabled", "true");

  // Leaving the select for the switch saves the role; the press itself waits.
  await user.click(toggle);
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-disabled", "true");
  release();
  await screen.findByText("Current account is now Everyday");
  await waitFor(() => expect(toggle).toBeChecked());
  await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
  expect(patches).toEqual([]);

  await user.click(toggle);
  await waitFor(() => expect(patches).toEqual([{ in_expenses: false }]));
  await waitFor(() => expect(toggle).not.toBeChecked());
});

// --- The account's name ----------------------------------------------------------------------

/** The list and PATCH for one account, renamed as the server would; records each patch. */
function renamable(start: object) {
  const patches: unknown[] = [];
  let current = { ...start };
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json([current])),
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { display_name?: string };
      patches.push(body);
      current = { ...current, ...body };
      return HttpResponse.json(current);
    }),
  );
  return patches;
}

test("the Name field comes first and saves on blur and on Enter, only when it changed", async () => {
  const patches = renamable(bank);
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByRole("textbox", { name: "Name" });
  expect(field).toHaveValue("Current account");
  expect(field).toHaveAttribute("maxLength", "120");
  // The first control, above the sync settings.
  expect(
    field.compareDocumentPosition(screen.getByLabelText(/how often/i)) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(field).toHaveAccessibleDescription("Shown everywhere in finpanel.");

  // Leaving it untouched, or changed only by spaces, sends nothing.
  await user.click(field);
  await user.tab();
  await user.clear(field);
  await user.type(field, "  Current account ");
  await user.tab();
  expect(patches).toEqual([]);

  await user.clear(field);
  await user.type(field, "Joint");
  await user.tab();
  await waitFor(() => expect(patches).toEqual([{ display_name: "Joint" }]));
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  // The title is the account's current name.
  expect(
    await screen.findByRole("dialog", { name: "Joint" }),
  ).toBeInTheDocument();
  expect(field).toHaveValue("Joint");

  await user.clear(field);
  await user.type(field, "Household bills{Enter}");
  await waitFor(() =>
    expect(patches).toEqual([
      { display_name: "Joint" },
      { display_name: "Household bills" },
    ]),
  );
  expect(field).toHaveFocus();
  expect(
    await screen.findByRole("dialog", { name: "Household bills" }),
  ).toBeInTheDocument();
});

test("Escape in the Name field puts the saved name back, sends nothing and keeps the dialog open", async () => {
  const patches = renamable(bank);
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={onClose} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, "Something else");
  await user.keyboard("{Escape}");
  expect(field).toHaveValue("Current account");
  await user.tab();
  expect(patches).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();
});

test("an empty name says so on leaving the field, never while typing, and sends nothing", async () => {
  const patches = renamable(bank);
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, "   ");
  expect(
    screen.queryByText("Give the account a name."),
  ).not.toBeInTheDocument();
  expect(field).not.toHaveAttribute("aria-invalid", "true");

  await user.tab();
  expect(field).toHaveAccessibleDescription("Give the account a name.");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(patches).toEqual([]);

  // It goes as soon as there is a name again.
  await user.type(field, "J");
  expect(
    screen.queryByText("Give the account a name."),
  ).not.toBeInTheDocument();
});

test("a renamed bank account names the bank's own name, and Use the bank’s name puts it back", async () => {
  const aliased = {
    ...bank,
    provider_name: "Conta a ordem",
    product: "Current",
  };
  const patches = renamable(aliased);
  const user = userEvent.setup();
  render(<ManageAccountDialog account={aliased} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByRole("textbox", { name: "Name" });
  expect(field).toHaveAccessibleDescription(
    "Shown everywhere in finpanel. Your bank calls it “Conta a ordem”.",
  );
  const restore = screen.getByRole("button", { name: "Use the bank’s name" });
  // A real button, not bare text.
  expect(restore).toHaveClass("border-border-strong");

  await user.click(restore);
  await waitFor(() =>
    expect(patches).toEqual([{ display_name: "Conta a ordem" }]),
  );
  await waitFor(() => expect(field).toHaveValue("Conta a ordem"));
  expect(
    await screen.findByRole("dialog", { name: "Conta a ordem" }),
  ).toBeInTheDocument();
  // Now it is the bank's name: nothing to put back, and the plain hint.
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Use the bank’s name" }),
    ).not.toBeInTheDocument(),
  );
  expect(field).toHaveAccessibleDescription("Shown everywhere in finpanel.");
});

test("without a provider name the bank's name is the product, cut to the 120 characters a name can hold", async () => {
  const long = "Conta ".repeat(30).trim(); // 179 characters
  const aliased = { ...bank, provider_name: null, product: long };
  const patches = renamable(aliased);
  const user = userEvent.setup();
  render(<ManageAccountDialog account={aliased} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  await user.click(screen.getByRole("button", { name: "Use the bank’s name" }));
  await waitFor(() =>
    expect(patches).toEqual([{ display_name: long.slice(0, 120).trim() }]),
  );
});

test("a manual account has the Name field with the plain hint and no bank button", () => {
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByRole("textbox", { name: "Name" });
  expect(field).toHaveValue("Cash at a broker");
  expect(field).toHaveAccessibleDescription("Shown everywhere in finpanel.");
  expect(
    screen.queryByRole("button", { name: "Use the bank’s name" }),
  ).not.toBeInTheDocument();
});

test("Enter then leaving the field sends the name once, even while it is still saving", async () => {
  const patches: unknown[] = [];
  let current = { ...bank };
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json([current])),
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { display_name: string };
      patches.push(body);
      await held;
      current = { ...current, ...body };
      return HttpResponse.json(current);
    }),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={bank} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, "Joint{Enter}");
  await waitFor(() => expect(patches).toHaveLength(1));
  // Left while the save is still out: the same name isn't sent again.
  await user.tab();
  expect(field).toHaveValue("Joint");
  release();
  expect(
    await screen.findByRole("dialog", { name: "Joint" }),
  ).toBeInTheDocument();
  await user.click(field);
  await user.tab();
  expect(patches).toEqual([{ display_name: "Joint" }]);
});

test("Use the bank’s name while a new name is typed saves only the bank's name", async () => {
  const aliased = { ...bank, provider_name: "Conta a ordem" };
  const patches = renamable(aliased);
  const user = userEvent.setup();
  render(<ManageAccountDialog account={aliased} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const field = screen.getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, "Typed but not kept");
  await user.click(screen.getByRole("button", { name: "Use the bank’s name" }));
  await waitFor(() => expect(field).toHaveValue("Conta a ordem"));
  await user.tab();
  expect(patches).toEqual([{ display_name: "Conta a ordem" }]);
});

test("a name typed and then left by closing the dialog is still saved", async () => {
  const patches = renamable(bank);
  function Harness() {
    const [open, setOpen] = useState(true);
    return open ? (
      <ManageAccountDialog account={bank} onClose={() => setOpen(false)} />
    ) : null;
  }
  const user = userEvent.setup();
  render(<Harness />, { wrapper: TestProviders });
  const field = screen.getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, "Joint");
  // The footer's Close, the last of the two.
  await user.click(screen.getAllByRole("button", { name: /^close$/i }).at(-1)!);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(patches).toEqual([{ display_name: "Joint" }]));
});

// ── Belongs to (children's savings) ─────────────────────────────────────────────────────

/** Children's savings on (or off), with these children. */
function childrenAre(children: { id: string; name: string }[], enabled = true) {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "navigation.enabled_pages",
          type: "json",
          is_secret: false,
          group: "general",
          label_key: "settings.navigation.pages",
          is_set: true,
          hint: null,
          value: enabled
            ? ["home", "expenses", "plan", "investments", "children"]
            : ["home", "expenses", "plan", "investments"],
        },
      ]),
    ),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({
        enabled,
        children: children.map((c) => ({ ...c, holdings: 0, accounts: 0 })),
      }),
    ),
  );
}

test("Belongs to appears in Manage account only while children are on", async () => {
  childrenAre([{ id: "c-1", name: "Mira" }], false);
  const first = render(
    <ManageAccountDialog account={manual} onClose={() => {}} />,
    { wrapper: TestProviders },
  );
  await screen.findByRole("dialog");
  await new Promise((r) => setTimeout(r, 50));
  expect(
    screen.queryByRole("combobox", { name: "Belongs to" }),
  ).not.toBeInTheDocument();
  first.unmount();

  // On, but no child yet: nothing to choose.
  childrenAre([]);
  const second = render(
    <ManageAccountDialog account={manual} onClose={() => {}} />,
    { wrapper: TestProviders },
  );
  await screen.findByRole("dialog");
  await new Promise((r) => setTimeout(r, 50));
  expect(
    screen.queryByRole("combobox", { name: "Belongs to" }),
  ).not.toBeInTheDocument();
  second.unmount();

  childrenAre([
    { id: "c-1", name: "Mira" },
    { id: "c-2", name: "Maria" },
  ]);
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const owner = (await screen.findByRole("combobox", {
    name: "Belongs to",
  })) as HTMLSelectElement;
  expect([...owner.options].map((o) => o.textContent)).toEqual([
    "Household",
    "Mira",
    "Maria",
  ]);
  expect(owner).toHaveValue("");
  expect(owner).toHaveAccessibleDescription(
    "A child's account counts on their page only.",
  );
});

test("giving an account to a child saves at once, with an Undo that gives it back", async () => {
  childrenAre([{ id: "c-1", name: "Mira" }]);
  let owner: string | null = null;
  const patches: unknown[] = [];
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([{ ...manual, owner_child_id: owner }]),
    ),
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { owner_child_id: string | null };
      patches.push(body);
      owner = body.owner_child_id;
      return HttpResponse.json({ ...manual, owner_child_id: owner });
    }),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const select = await screen.findByRole("combobox", { name: "Belongs to" });
  await user.selectOptions(select, "c-1");
  await waitFor(() => expect(patches).toEqual([{ owner_child_id: "c-1" }]));
  expect(
    await screen.findByText("Cash at a broker now belongs to Mira"),
  ).toBeInTheDocument();
  await waitFor(() => expect(select).toHaveValue("c-1"));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(patches).toEqual([
      { owner_child_id: "c-1" },
      { owner_child_id: null },
    ]),
  );
  expect(
    await screen.findByText("Cash at a broker is back with the household"),
  ).toBeInTheDocument();
  await waitFor(() => expect(select).toHaveValue(""));
});

test("a refused owner goes back to what it was, and says why under the select", async () => {
  childrenAre([
    { id: "c-1", name: "Mira" },
    { id: "c-2", name: "Maria" },
  ]);
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json([manual])),
    http.patch("/api/v1/accounts/:id", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "conflict",
          status: 409,
          detail:
            "Maria has units here: it can belong only to Maria or the household",
        },
        { status: 409 },
      ),
    ),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const select = await screen.findByRole("combobox", { name: "Belongs to" });
  await user.selectOptions(select, "c-1");
  expect(
    await screen.findByText(
      "Maria has units here: it can belong only to Maria or the household",
    ),
  ).toBeInTheDocument();
  expect(select).toHaveValue("");
  expect(select).toHaveAttribute("aria-invalid", "true");
});

test("Belongs to keeps the keyboard focus while it saves", async () => {
  childrenAre([{ id: "c-1", name: "Mira" }]);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json([manual])),
    http.patch("/api/v1/accounts/:id", async () => {
      await held;
      return HttpResponse.json({ ...manual, owner_child_id: "c-1" });
    }),
  );
  const user = userEvent.setup();
  render(<ManageAccountDialog account={manual} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  const select = await screen.findByRole("combobox", { name: "Belongs to" });
  await user.selectOptions(select, "c-1");
  await waitFor(() => expect(select).toHaveAttribute("aria-busy", "true"));
  expect(select).not.toBeDisabled();
  expect(select).toHaveFocus();
  release();
  expect(
    await screen.findByText("Cash at a broker now belongs to Mira"),
  ).toBeInTheDocument();
  expect(select).toHaveFocus();
});

test("a Kraken account's settings hold its name, role, Archive and Delete, and nothing Kraken decides", async () => {
  planLists([
    planAccountFixture({
      account_id: "k1",
      display_name: "Kraken",
      kind: "exchange",
      role: "investing",
    }),
  ]);
  const kraken = {
    ...bank,
    id: "k1",
    kind: "exchange",
    connection_id: null,
    aspsp_name: null,
    display_name: "Kraken",
    iban_tail: null,
    transaction_count: 0,
    balance: { ...bank.balance, balance_type: "provider" },
  };
  render(<ManageAccountDialog account={kraken} onClose={() => {}} />, {
    wrapper: TestProviders,
  });
  expect(screen.getByLabelText("Name")).toHaveValue("Kraken");
  // The role is there, under a title that no longer says Expenses.
  expect(
    await screen.findByRole("heading", { name: "Monthly plan" }),
  ).toBeInTheDocument();
  expect(await screen.findByRole("combobox")).toBeInTheDocument();
  // Kraken syncs every 6 hours, keeps no transactions, and its cash comes from Kraken.
  expect(screen.queryByLabelText(/how often/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/how far back/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/transactions/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Save" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("switch", { name: /Show in Expenses/ }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
});

test("archiving a Kraken account with a key says finpanel forgets the key; other accounts keep the plain warning", async () => {
  const KRAKEN_WARNING =
    "Its history is kept, and you can restore it later. finpanel forgets its Kraken key: delete it on Kraken too.";
  const PLAIN = "Its history is kept, and you can restore it later.";
  const kraken = {
    ...bank,
    id: "k1",
    kind: "exchange",
    connection_id: null,
    aspsp_name: null,
    display_name: "Kraken",
    iban_tail: null,
    transaction_count: 0,
  };
  const user = userEvent.setup();
  for (const [account, body] of [
    [kraken, KRAKEN_WARNING],
    // Disconnected already: there is no key left to forget.
    [{ ...kraken, connection_status: "revoked" }, PLAIN],
    [bank, PLAIN],
    [manual, PLAIN],
  ] as const) {
    const { unmount } = render(
      <ManageAccountDialog account={account} onClose={() => {}} />,
      { wrapper: TestProviders },
    );
    await user.click(screen.getByRole("button", { name: /^archive$/i }));
    const confirm = await screen.findByRole("dialog", {
      name: `Archive ${account.display_name}?`,
    });
    expect(within(confirm).getByText(body)).toBeInTheDocument();
    unmount();
  }
});

describe("a crypto wallet's settings", () => {
  const wallet = {
    ...manual,
    id: "w1",
    display_name: "Cold wallet",
    currency: "EUR",
    manual_kind: "crypto_wallet",
    in_expenses: false,
    balance: null,
  };

  test("hold its name, a line saying where its coins go, Archive, Delete and Close: no balance, no plan", async () => {
    render(<ManageAccountDialog account={wallet} onClose={() => {}} />, {
      wrapper: TestProviders,
    });
    const dialog = screen.getByRole("dialog", { name: "Cold wallet" });
    expect(within(dialog).getByLabelText(/^name$/i)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/balance/i)).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: /^save$/i }),
    ).not.toBeInTheDocument();
    const hint = within(dialog).getByText(/It holds coins, not money/);
    expect(hint).toHaveTextContent(
      "It holds coins, not money: record them on Investments with Buy, Sell or Edit units.",
    );
    expect(hint).toHaveClass("text-sm", "text-text-muted");
    expect(
      within(hint).getByRole("link", { name: "Investments" }),
    ).toHaveAttribute("href", "/investments");
    // No Monthly plan and Expenses section at all.
    expect(
      within(dialog).queryByRole("heading", { name: /monthly plan/i }),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("switch")).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("combobox", { name: /^role$/i }),
    ).not.toBeInTheDocument();
    // The footer: Archive and Delete, then Close (the dialog's own × is a second "Close").
    for (const name of ["Archive", "Delete"])
      expect(within(dialog).getByRole("button", { name })).toBeInTheDocument();
    expect(
      within(dialog).getAllByRole("button", { name: "Close" }).length,
    ).toBeGreaterThan(0);
  });

  test("a child's wallet points to the child's page, by name", async () => {
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          {
            key: "navigation.enabled_pages",
            is_set: true,
            value: ["home", "investments", "children"],
          },
        ]),
      ),
      http.get("/api/v1/household/children", () =>
        HttpResponse.json({
          enabled: true,
          children: [{ id: "c-1", name: "Mira", holdings: 0, accounts: 1 }],
        }),
      ),
    );
    render(
      <ManageAccountDialog
        account={{ ...wallet, owner_child_id: "c-1" }}
        onClose={() => {}}
      />,
      { wrapper: TestProviders },
    );
    const link = await screen.findByRole("link", { name: "Mira's page" });
    expect(link).toHaveAttribute("href", "/children/c-1");
    expect(link.closest("p")).toHaveTextContent(
      "It holds coins, not money: record them on Mira's page with Buy, Sell or Edit units.",
    );
  });
});

test("a tracker's account keeps the switch off and says where to change it", async () => {
  planLists([planAccountFixture({ account_id: "a1", kind: "bank" })]);
  server.use(
    http.get("/api/v1/trackers", () =>
      HttpResponse.json([tracker({ archived_at: "2026-10-01T00:00:00Z" })]),
    ),
  );
  const patches: unknown[] = [];
  server.use(
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      patches.push(await request.json());
      return HttpResponse.json(bank);
    }),
  );
  const owned = { ...bank, in_expenses: false, tracker_id: "tr-pottery" };
  server.use(http.get("/api/v1/accounts", () => HttpResponse.json([owned])));
  const navigate = vi.fn();
  const user = userEvent.setup();
  render(<ManageAccountDialog account={owned} onClose={() => {}} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TestProviders navigate={navigate}>{children}</TestProviders>
    ),
  });
  // A role change never turns the switch on for a tracker account: no note saying it does.
  await screen.findByRole("combobox", { name: /^role$/i });
  expect(
    screen.queryByText(/also sets Show in Expenses/),
  ).not.toBeInTheDocument();
  const toggle = screen.getByRole("switch", { name: "Show in Expenses" });
  expect(toggle).toBeDisabled();
  expect(toggle).not.toBeChecked();
  await waitFor(() =>
    expect(toggle).toHaveAccessibleDescription(
      "Belongs to Pottery stall, so its entries show on its page.",
    ),
  );
  expect(
    screen.getByRole("link", { name: "Change in Admin → Trackers" }),
  ).toHaveAttribute("href", "/admin/trackers?tracker=tr-pottery");
  await user.click(toggle);
  expect(patches).toEqual([]);
  await user.click(
    screen.getByRole("link", { name: "Change in Admin → Trackers" }),
  );
  expect(navigate).toHaveBeenCalledTimes(1);
  const arg = (navigate.mock.calls[0] as unknown[])[0] as {
    to: string;
    search: () => Record<string, string>;
  };
  expect(arg.to).toBe("/admin/trackers");
  expect(arg.search()).toEqual({ tracker: "tr-pottery" });
});

test("an account with no tracker has no link to Trackers", async () => {
  planLists([planAccountFixture({ account_id: "a1", kind: "bank" })]);
  render(
    <ManageAccountDialog
      account={{ ...bank, tracker_id: null }}
      onClose={() => {}}
    />,
    { wrapper: TestProviders },
  );
  await screen.findByRole("combobox", { name: /^role$/i });
  expect(
    screen.getByRole("switch", { name: "Show in Expenses" }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("link", { name: /Trackers/ }),
  ).not.toBeInTheDocument();
});
