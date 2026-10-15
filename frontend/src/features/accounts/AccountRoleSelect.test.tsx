import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { usePlanSettings, type PlanAccount } from "@/features/plan/api";
import { planAccountFixture, settingsFixture } from "@/features/plan/fixtures";
import { AccountRoleSelect } from "./AccountRoleSelect";

// Invented names and figures only.
const ID = "acc-rainy";
const NAME = "Rainy day";

const account = (in_expenses: boolean) => ({
  id: ID,
  kind: "manual",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: NAME,
  provider_name: null,
  product: null,
  iban_tail: null,
  currency: "EUR",
  manual_kind: "cash",
  include_in_totals: true,
  in_expenses,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: null,
  last_sync_status: null,
  last_sync_error: null,
  archived_at: null,
  transaction_count: 0,
  balance: null,
});

type Call = { method: string; body?: unknown };

/**
 * A server that behaves like the real one for a role: a role-only PUT keeps what the new role
 * can hold (`set_role`), a role change sets Show in Expenses, a DELETE leaves it.
 */
function backend(start: PlanAccount, inExpenses: boolean) {
  let plan = start;
  let shown = inExpenses;
  const calls: Call[] = [];
  // While set, the plan's settings answer only once released.
  let held: Promise<void> | null = null;
  const hold = () => {
    let release!: () => void;
    held = new Promise<void>((r) => (release = r));
    return () => {
      held = null;
      release();
    };
  };
  server.use(
    http.get("/api/v1/plan/settings", async () => {
      if (held) await held;
      return HttpResponse.json(settingsFixture({ accounts: [plan] }));
    }),
    http.get("/api/v1/accounts", () => HttpResponse.json([account(shown)])),
    http.put("/api/v1/plan/settings/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as Partial<PlanAccount> & {
        role: NonNullable<PlanAccount["role"]>;
      };
      calls.push({ method: "PUT", body });
      const changed = plan.role !== body.role;
      if (body.role === "everyday") {
        plan = {
          ...plan,
          role: "everyday",
          buffer:
            body.buffer ?? (plan.role === "everyday" ? plan.buffer : "0.0000"),
          share: null,
          match_text: null,
        };
      } else {
        const kept = plan.role !== null && plan.role !== "everyday";
        plan = {
          ...plan,
          role: body.role,
          buffer: null,
          share: body.share ?? (kept ? plan.share : "0.00"),
          match_text:
            "match_text" in body
              ? (body.match_text ?? null)
              : kept
                ? plan.match_text
                : null,
        };
      }
      if (changed) shown = body.role === "everyday";
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete("/api/v1/plan/settings/accounts/:id", () => {
      calls.push({ method: "DELETE" });
      plan = { ...plan, role: null, buffer: null, share: null };
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const body = (await request.json()) as { in_expenses: boolean };
      calls.push({ method: "PATCH", body });
      shown = body.in_expenses;
      return HttpResponse.json(account(shown));
    }),
  );
  return { calls, hold };
}

/** Reads the plan's settings the way the dialog does, and hands the account to the select. */
function Harness({
  layout,
  visible = true,
}: {
  layout?: "stack" | "row";
  /** False: the select has gone (its dialog closed), the toasts stay. */
  visible?: boolean;
}) {
  const settings = usePlanSettings();
  const plan = settings.data?.accounts.find((a) => a.account_id === ID);
  return plan && visible ? (
    <AccountRoleSelect plan={plan} layout={layout} />
  ) : null;
}

function show(layout?: "stack" | "row") {
  render(<Harness layout={layout} />, { wrapper: TestProviders });
  return screen.findByRole("combobox", { name: /^role$/i });
}

const manual = (overrides: Partial<PlanAccount> = {}) =>
  planAccountFixture({ account_id: ID, display_name: NAME, ...overrides });

test("choosing Savings saves the role alone, at once, with Undo in the toast", async () => {
  const { calls } = backend(manual(), true);
  const user = userEvent.setup();
  const role = await show();
  expect(role).toHaveValue("none");

  await user.selectOptions(role, "savings");

  await waitFor(() =>
    expect(calls).toEqual([{ method: "PUT", body: { role: "savings" } }]),
  );
  const toast = await screen.findByRole("status");
  await within(toast).findByText(`${NAME} is now Savings`);
  expect(
    within(toast).getByRole("button", { name: "Undo" }),
  ).toBeInTheDocument();
  await waitFor(() => expect(role).toHaveValue("savings"));
  expect(role).toBeEnabled();
});

test("choosing Not in the routine removes the role", async () => {
  const { calls } = backend(manual({ role: "savings", share: "40.00" }), false);
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "none");

  await waitFor(() => expect(calls).toEqual([{ method: "DELETE" }]));
  expect(
    await screen.findByText(`${NAME} is no longer in the monthly plan`),
  ).toBeInTheDocument();
  await waitFor(() => expect(role).toHaveValue("none"));
});

test("Undo puts back the role with its stored share and match text", async () => {
  const { calls } = backend(
    manual({ role: "savings", share: "40.00", match_text: "TO RAINY" }),
    false,
  );
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "everyday");
  await screen.findByText(`${NAME} is now Everyday`);
  await waitFor(() => expect(role).toHaveValue("everyday"));
  await user.click(screen.getByRole("button", { name: "Undo" }));

  await waitFor(() =>
    expect(calls).toEqual([
      { method: "PUT", body: { role: "everyday" } },
      {
        method: "PUT",
        body: { role: "savings", share: "40.00", match_text: "TO RAINY" },
      },
      // Savings again hides it, as it was: no PATCH needed.
    ]),
  );
  await waitFor(() => expect(role).toHaveValue("savings"));
  // Settled (Undo has read everything back): still only those two writes.
  await waitFor(() => expect(role).toBeEnabled());
  expect(calls).toHaveLength(2);
});

test("Undo keeps a Show in Expenses choice the role change overrode", async () => {
  // A savings account the person chose to show in Expenses: the new role hid it, the old
  // role alone would hide it again, so Undo turns it back on.
  const { calls } = backend(
    manual({ role: "savings", share: "40.00", kind: "bank" }),
    true,
  );
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "investing");
  await screen.findByText(`${NAME} is now Investing`);
  await user.click(screen.getByRole("button", { name: "Undo" }));

  await waitFor(() =>
    expect(calls).toEqual([
      { method: "PUT", body: { role: "investing" } },
      // A bank account has no match text to send back.
      { method: "PUT", body: { role: "savings", share: "40.00" } },
      { method: "PATCH", body: { in_expenses: true } },
    ]),
  );
});

test("Undo of a first role removes it again and restores Show in Expenses", async () => {
  const { calls } = backend(manual(), false);
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "everyday");
  await screen.findByText(`${NAME} is now Everyday`);
  await user.click(screen.getByRole("button", { name: "Undo" }));

  await waitFor(() =>
    expect(calls).toEqual([
      { method: "PUT", body: { role: "everyday" } },
      { method: "DELETE" },
      { method: "PATCH", body: { in_expenses: false } },
    ]),
  );
  await waitFor(() => expect(role).toHaveValue("none"));
});

test("Undo of an everyday buffer sends the stored buffer back, and no PATCH when nothing moved", async () => {
  const { calls } = backend(
    manual({ role: "everyday", buffer: "150.0000" }),
    true,
  );
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "none");
  await screen.findByText(`${NAME} is no longer in the monthly plan`);
  await user.click(screen.getByRole("button", { name: "Undo" }));

  await waitFor(() =>
    expect(calls).toEqual([
      { method: "DELETE" },
      { method: "PUT", body: { role: "everyday", buffer: "150.0000" } },
    ]),
  );
  await waitFor(() => expect(role).toHaveValue("everyday"));
  // Settled (Undo has read everything back): still only those two writes.
  await waitFor(() => expect(role).toBeEnabled());
  expect(calls).toHaveLength(2);
});

test("a refused role puts the select back and says why under it", async () => {
  backend(manual({ role: "everyday", buffer: "0.0000" }), true);
  server.use(
    http.put("/api/v1/plan/settings/accounts/:id", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "Conflict",
          status: 409,
          detail: "That account can't take part.",
        },
        { status: 409 },
      ),
    ),
  );
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "savings");

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "The role wasn’t saved: That account can't take part. Choose it again to retry.",
  );
  expect(role).toHaveValue("everyday");
  expect(role).toBeEnabled();
  expect(screen.queryByText(/is now/)).not.toBeInTheDocument();
});

test("the select is disabled while it saves, showing the role chosen", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  backend(manual(), true);
  server.use(
    http.put("/api/v1/plan/settings/accounts/:id", async () => {
      await held;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "investing");

  await waitFor(() => expect(role).toBeDisabled());
  expect(role).toHaveValue("investing");
  release();
  await waitFor(() => expect(role).toBeEnabled());
});

test("only the role: no buffer, share or match text field, and no Save role", async () => {
  backend(manual({ role: "savings", share: "40.00" }), false);
  await show();
  expect(screen.queryByLabelText(/^buffer$/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/^share$/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText(/transfers to it look like/i),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("the hint says what the role does, and that it sets Show in Expenses", async () => {
  backend(manual({ role: "everyday", buffer: "0.0000" }), true);
  const role = await show();
  expect(role).toHaveAccessibleDescription(
    "Its balance counts toward what’s available, and it pays the bills. Changing the role also sets Show in Expenses: on for Everyday, off for Savings and Investing.",
  );
});

test.each([
  ["everyday", "Set its buffer in Monthly plan"],
  ["savings", "Set its share in Monthly plan"],
  ["investing", "Set its share in Monthly plan"],
] as const)(
  "a %s account links to Monthly plan, and shows no figure",
  async (r, text) => {
    backend(
      manual(
        r === "everyday"
          ? { role: r, buffer: "75.0000" }
          : { role: r, share: "35.00" },
      ),
      true,
    );
    await show();
    expect(screen.getByRole("link", { name: text })).toHaveAttribute(
      "href",
      "/admin/plan",
    );
    expect(screen.queryByText(/75|35/)).not.toBeInTheDocument();
  },
);

test("an account outside the routine has no Monthly plan link", async () => {
  backend(manual(), true);
  await show();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("an account in another currency can't take a role and says why", async () => {
  backend(manual({ currency: "USD", eligible: false }), true);
  const role = await show();
  expect(role).toBeDisabled();
  expect(role).toHaveValue("none");
  expect(role).toHaveAccessibleDescription(/USD.*EUR/);
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("in a row of the new-accounts panel, the hint leaves Show in Expenses to the panel", async () => {
  backend(manual({ role: "savings", share: "10.00" }), false);
  const role = await show("row");
  expect(role).toHaveAccessibleDescription(
    "Receives a share of what’s available.",
  );
});

test("after a change, the select stays disabled until the plan is read back", async () => {
  // A second change made before then would snapshot the old values for its Undo.
  const { calls, hold } = backend(
    manual({ role: "savings", share: "40.00" }),
    false,
  );
  const user = userEvent.setup();
  const role = await show();
  const release = hold();

  await user.selectOptions(role, "investing");
  await waitFor(() =>
    expect(calls).toEqual([{ method: "PUT", body: { role: "investing" } }]),
  );
  await screen.findByText(`${NAME} is now Investing`);
  expect(role).toBeDisabled();
  expect(role).toHaveValue("investing");

  release();
  await waitFor(() => expect(role).toBeEnabled());
  expect(role).toHaveValue("investing");
});

test("Undo holds the select until the restored role is read back", async () => {
  const { calls, hold } = backend(
    manual({ role: "savings", share: "40.00" }),
    false,
  );
  const user = userEvent.setup();
  const role = await show();
  await user.selectOptions(role, "none");
  await screen.findByText(`${NAME} is no longer in the monthly plan`);
  await waitFor(() => expect(role).toBeEnabled());
  const release = hold();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(role).toBeDisabled();

  release();
  await waitFor(() => expect(role).toBeEnabled());
  expect(role).toHaveValue("savings");
});

test("Undo still restores everything once the select has gone, as when its dialog closed", async () => {
  // Savings at 40%, shown in Expenses by the person's choice; a slip to Everyday.
  const { calls } = backend(
    manual({ role: "savings", share: "40.00", match_text: "TO RAINY" }),
    true,
  );
  const user = userEvent.setup();
  const { rerender } = render(<Harness />, { wrapper: TestProviders });
  await user.selectOptions(
    await screen.findByRole("combobox", { name: /^role$/i }),
    "everyday",
  );
  await screen.findByText(`${NAME} is now Everyday`);

  rerender(<Harness visible={false} />);
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Undo" }));

  await waitFor(() =>
    expect(calls).toEqual([
      { method: "PUT", body: { role: "everyday" } },
      {
        method: "PUT",
        body: { role: "savings", share: "40.00", match_text: "TO RAINY" },
      },
      { method: "PATCH", body: { in_expenses: true } },
    ]),
  );
  // What the server now holds is what was there before the slip.
  rerender(<Harness />);
  const role = await screen.findByRole("combobox", { name: /^role$/i });
  await waitFor(() => expect(role).toHaveValue("savings"));
});
