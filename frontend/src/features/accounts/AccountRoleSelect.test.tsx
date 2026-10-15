import {
  configure,
  getConfig,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { usePlanSettings, type PlanAccount } from "@/features/plan/api";
import { planAccountFixture, settingsFixture } from "@/features/plan/fixtures";
import { AccountRoleSelect } from "./AccountRoleSelect";
import { resetRoleWrites } from "./roleWrites";

afterEach(resetRoleWrites);

// A role is saved 700 ms after the last change: give the waits room beyond the default 1 s on a
// loaded machine.
const defaultTimeout = getConfig().asyncUtilTimeout;
beforeAll(() => configure({ asyncUtilTimeout: 3000 }));
afterAll(() => configure({ asyncUtilTimeout: defaultTimeout }));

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
  // While set, a role write (PUT or DELETE) is recorded, then answers only once released.
  let writesHeld: Promise<void> | null = null;
  const holdWrites = () => {
    let release!: () => void;
    writesHeld = new Promise<void>((r) => (release = r));
    return () => {
      writesHeld = null;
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
      if (writesHeld) await writesHeld;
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
    http.delete("/api/v1/plan/settings/accounts/:id", async () => {
      calls.push({ method: "DELETE" });
      if (writesHeld) await writesHeld;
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
  return { calls, hold, holdWrites };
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

test("choosing Savings saves the role alone once settled, with Undo in the toast", async () => {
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

test("the select stays enabled and keeps the focus while it saves, busy until read back", async () => {
  // A disabled control drops the keyboard focus, so a save only marks it busy.
  const { calls, holdWrites } = backend(manual(), true);
  const user = userEvent.setup();
  const role = await show();
  role.focus();
  const release = holdWrites();

  await user.selectOptions(role, "investing");
  expect(role).toHaveAttribute("aria-busy", "true");
  await waitFor(
    () =>
      expect(calls).toEqual([{ method: "PUT", body: { role: "investing" } }]),
    { timeout: 2000 },
  );
  expect(role).toBeEnabled();
  expect(role).toHaveFocus();
  expect(role).toHaveValue("investing");
  expect(role).toHaveAttribute("aria-busy", "true");

  release();
  await screen.findByText(`${NAME} is now Investing`);
  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
  expect(role).toHaveFocus();
  expect(role).toHaveValue("investing");
});

test("quick changes save only the role settled on, once", async () => {
  // Windows and Linux: ArrowDown on a closed select fires a change at every step.
  const { calls } = backend(manual({ role: "savings", share: "40.00" }), false);
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "everyday");
  await user.selectOptions(role, "investing");

  await waitFor(
    () =>
      expect(calls).toEqual([{ method: "PUT", body: { role: "investing" } }]),
    { timeout: 2000 },
  );
  await screen.findByText(`${NAME} is now Investing`);
  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
  expect(calls).toHaveLength(1);
  expect(screen.queryByText(`${NAME} is now Everyday`)).not.toBeInTheDocument();
});

test("leaving the select saves the role chosen at once", async () => {
  const { calls } = backend(manual(), true);
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "everyday");
  expect(calls).toEqual([]);
  await user.tab();

  // Well inside the wait the select gives a change of mind.
  await waitFor(
    () =>
      expect(calls).toEqual([{ method: "PUT", body: { role: "everyday" } }]),
    { timeout: 300 },
  );
});

test("settling back on the stored role saves nothing", async () => {
  const { calls } = backend(manual({ role: "savings", share: "40.00" }), false);
  const user = userEvent.setup();
  const role = await show();

  await user.selectOptions(role, "investing");
  await user.selectOptions(role, "savings");
  await user.tab();

  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
  expect(calls).toEqual([]);
  expect(role).toHaveValue("savings");
  expect(screen.queryByText(/is now/)).not.toBeInTheDocument();
});

test("a role chosen while a save runs is saved after it, and its Undo restores what that save left", async () => {
  // Not in the routine and shown in Expenses; Savings is saved (and hides it), then Everyday.
  const { calls, holdWrites } = backend(manual(), true);
  const user = userEvent.setup();
  const role = await show();
  const release = holdWrites();

  await user.selectOptions(role, "savings");
  await user.tab();
  await waitFor(() =>
    expect(calls).toEqual([{ method: "PUT", body: { role: "savings" } }]),
  );
  await user.selectOptions(role, "everyday");
  await user.tab();
  // The first save is still running: the second waits for it.
  await new Promise((r) => setTimeout(r, 100));
  expect(calls).toHaveLength(1);
  expect(role).toHaveValue("everyday");

  release();
  await waitFor(() =>
    expect(calls).toEqual([
      { method: "PUT", body: { role: "savings" } },
      { method: "PUT", body: { role: "everyday" } },
    ]),
  );
  await screen.findByText(`${NAME} is now Savings`);
  const second = (await screen.findByText(`${NAME} is now Everyday`))
    .parentElement as HTMLElement;
  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
  expect(role).toHaveValue("everyday");

  await user.click(within(second).getByRole("button", { name: "Undo" }));

  // Back to Savings as the first save left it (share 0, hidden): not to the start.
  await waitFor(() =>
    expect(calls.slice(2)).toEqual([
      {
        method: "PUT",
        body: { role: "savings", share: "0.00", match_text: null },
      },
    ]),
  );
  await waitFor(() => expect(role).toHaveValue("savings"));
  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
  expect(calls).toHaveLength(3);
});

test("a role chosen and not yet saved is saved when the select goes, as when its dialog closed", async () => {
  const { calls } = backend(manual(), true);
  const user = userEvent.setup();
  const { rerender } = render(<Harness />, { wrapper: TestProviders });
  await user.selectOptions(
    await screen.findByRole("combobox", { name: /^role$/i }),
    "everyday",
  );

  rerender(<Harness visible={false} />);

  await waitFor(
    () =>
      expect(calls).toEqual([{ method: "PUT", body: { role: "everyday" } }]),
    { timeout: 300 },
  );
  expect(
    await screen.findByText(`${NAME} is now Everyday`),
  ).toBeInTheDocument();
});

test("a save refused after its select has gone says so in a toast", async () => {
  backend(manual(), true);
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
  const { rerender } = render(<Harness />, { wrapper: TestProviders });
  await user.selectOptions(
    await screen.findByRole("combobox", { name: /^role$/i }),
    "everyday",
  );

  rerender(<Harness visible={false} />);

  expect(
    await screen.findByText(
      `${NAME}’s role wasn’t saved: That account can't take part. Open the account and choose it again.`,
    ),
  ).toBeInTheDocument();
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

test("after a save, the select stays busy until the plan is read back", async () => {
  // A change made before then is saved after it, from the values read back.
  const { calls, hold } = backend(
    manual({ role: "savings", share: "40.00" }),
    false,
  );
  const user = userEvent.setup();
  const role = await show();
  const release = hold();

  await user.selectOptions(role, "investing");
  await user.tab();
  await waitFor(() =>
    expect(calls).toEqual([{ method: "PUT", body: { role: "investing" } }]),
  );
  await screen.findByText(`${NAME} is now Investing`);
  expect(role).toHaveAttribute("aria-busy", "true");
  expect(role).toBeEnabled();
  expect(role).toHaveValue("investing");

  release();
  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
  expect(role).toHaveValue("investing");
});

test("Undo keeps the select busy, never disabled, until the restored role is read back", async () => {
  const { calls, hold } = backend(
    manual({ role: "savings", share: "40.00" }),
    false,
  );
  const user = userEvent.setup();
  const role = await show();
  await user.selectOptions(role, "none");
  await user.tab();
  await screen.findByText(`${NAME} is no longer in the monthly plan`);
  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
  const release = hold();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(role).toHaveAttribute("aria-busy", "true");
  expect(role).toBeEnabled();

  release();
  await waitFor(() => expect(role).toHaveAttribute("aria-busy", "false"));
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
