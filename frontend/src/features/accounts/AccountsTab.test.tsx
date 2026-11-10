import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { planAccountFixture, settingsFixture } from "@/features/plan/fixtures";
import type { PlanAccount } from "@/features/plan/api";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsTab } from "./AccountsTab";
import { resetRoleWrites } from "./roleWrites";

afterEach(resetRoleWrites);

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
  // A move to Integrations: a real link, in the primary button's look.
  const setUp = screen.getByRole("link", { name: /set up enable banking/i });
  expect(setUp).toHaveAttribute("href", "/admin/integrations");
  expect(setUp).toHaveClass("bg-primary");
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

  expect(await screen.findByText("Everyday cash")).toBeInTheDocument();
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

// --- The new-accounts offer -------------------------------------------------------------

const OFFER = /name your new accounts? and give (it|them) a role/i;

const bankAccount = (
  id: string,
  display_name: string,
  connection_id = "c1",
) => ({
  ...activeManualAccount,
  id,
  kind: "bank",
  connection_id,
  aspsp_name: "Example Bank",
  connection_status: "active",
  manual_kind: null,
  iban_tail: "1111",
  display_name,
});

const connection = (id: string, account_count: number) => ({
  id,
  aspsp_name: "Example Bank",
  aspsp_country: "PT",
  status: "active",
  valid_until: "2027-01-01T00:00:00Z",
  authorized_at: "2026-10-13T10:00:00Z",
  account_count,
  last_error: null,
});

/**
 * A household with one manual account where "Add manually" creates each name typed, in turn,
 * and the plan's settings list every account that exists, with the roles saved so far. A rename
 * waits for `nameHeld` before it is stored and answered.
 */
function manualAdds(nameHeld?: Promise<void>) {
  const accounts = [activeManualAccount];
  const roles = new Map<string, PlanAccount>([
    [
      "m1",
      planAccountFixture({ account_id: "m1", display_name: "Everyday cash" }),
    ],
  ]);
  const puts: { id: string; body: unknown }[] = [];
  const patches: unknown[] = [];
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    http.get("/api/v1/accounts", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("include_archived") === "true"
          ? []
          : accounts,
      ),
    ),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    http.post("/api/v1/accounts", async ({ request }) => {
      const body = (await request.json()) as { display_name: string };
      const id = `m-new-${accounts.length}`;
      const fresh = {
        ...activeManualAccount,
        id,
        display_name: body.display_name,
        in_expenses: false,
      };
      accounts.push(fresh);
      roles.set(
        id,
        planAccountFixture({ account_id: id, display_name: body.display_name }),
      );
      return HttpResponse.json(fresh, { status: 201 });
    }),
    // Lists a new account only once it exists: proves the plan's settings are refetched.
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(settingsFixture({ accounts: [...roles.values()] })),
    ),
    http.put(
      "/api/v1/plan/settings/accounts/:id",
      async ({ params, request }) => {
        const body = (await request.json()) as { role: "everyday" };
        const id = String(params.id);
        puts.push({ id, body });
        const before = roles.get(id)!;
        roles.set(id, { ...before, role: body.role, buffer: "0.0000" });
        // A role change sets Show in Expenses, as the server does.
        if (before.role !== body.role) {
          const i = accounts.findIndex((a) => a.id === id);
          accounts[i] = { ...accounts[i]!, in_expenses: true };
        }
        return new HttpResponse(null, { status: 204 });
      },
    ),
    http.patch("/api/v1/accounts/:id", async ({ params, request }) => {
      const body = (await request.json()) as
        { in_expenses: boolean } | { display_name: string };
      patches.push(body);
      if ("display_name" in body) await nameHeld;
      const i = accounts.findIndex((a) => a.id === params.id);
      accounts[i] = { ...accounts[i]!, ...body };
      return HttpResponse.json(accounts[i]);
    }),
  );
  return { puts, patches };
}

async function addManually(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(
    await screen.findByRole("button", { name: /add manually/i }),
  );
  const dialog = screen.getByRole("dialog", { name: /add a manual account/i });
  await user.type(within(dialog).getByLabelText(/^name$/i), name);
  await user.type(within(dialog).getByLabelText(/opening balance/i), "10");
  await user.click(
    within(dialog).getByRole("button", { name: /^add account$/i }),
  );
}

test("a new manual account is offered a role at once, above the list, and Done puts the offer away", async () => {
  manualAdds();
  show();
  const user = userEvent.setup();
  await addManually(user, "Rainy day");

  const offer = await screen.findByRole("region", {
    name: "Name your new account and give it a role",
  });
  // Between the header and the list; never a modal.
  const header = screen.getByRole("heading", { name: "Accounts" });
  const listed = screen.getByRole("button", {
    name: "Settings for Everyday cash",
  });
  expect(
    header.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    offer.compareDocumentPosition(listed) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );

  const row = within(offer).getByRole("group", { name: "Rainy day" });
  // No guessing: it starts outside the routine. The row holds the account-setup pair, Role
  // and Show in Expenses, and nothing of the plan's own (buffer, share).
  expect(
    await within(row).findByRole("combobox", { name: /^role$/i }),
  ).toHaveValue("none");
  expect(
    within(row).getByRole("switch", { name: "Show in Expenses" }),
  ).not.toBeChecked();
  expect(within(row).getAllByRole("combobox")).toHaveLength(1);
  expect(within(row).getAllByRole("switch")).toHaveLength(1);
  expect(within(row).queryByLabelText(/^buffer$/i)).not.toBeInTheDocument();
  expect(within(row).queryByLabelText(/^share$/i)).not.toBeInTheDocument();
  expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  expect(within(row).getByText("EUR")).toBeInTheDocument();
  // Only the account just added, not the one that was already there.
  expect(within(offer).getAllByRole("group")).toHaveLength(1);

  // Focus follows the offer once the Add dialog has closed.
  await waitFor(() =>
    expect(
      within(offer).getByRole("heading", {
        name: "Name your new account and give it a role",
      }),
    ).toHaveFocus(),
  );

  await user.click(within(offer).getByRole("button", { name: /^done$/i }));
  expect(screen.queryByRole("region", { name: OFFER })).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Accounts" })).toHaveFocus(),
  );
});

test("each new account's row has a Name field beside its role, saved on leaving it", async () => {
  let release!: () => void;
  const { patches } = manualAdds(new Promise<void>((r) => (release = r)));
  show();
  const user = userEvent.setup();
  await addManually(user, "Rainy day");
  const offer = await screen.findByRole("region", { name: OFFER });
  const row = within(offer).getByRole("group", { name: "Rainy day" });
  const field = within(row).getByRole("textbox", { name: "Name" });
  const shown = within(row).getByRole("switch", { name: "Show in Expenses" });
  expect(field).toHaveValue("Rainy day");
  expect(field).toHaveAttribute("maxLength", "120");
  // Name, then Role, then Show in Expenses.
  const role = await within(row).findByRole("combobox", { name: /^role$/i });
  expect(
    field.compareDocumentPosition(role) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  await user.clear(field);
  expect(
    within(row).queryByText("Give the account a name."),
  ).not.toBeInTheDocument();
  await user.tab();
  expect(within(row).getByText("Give the account a name.")).toBeInTheDocument();
  expect(patches).toEqual([]);

  await user.type(field, "Holiday fund");
  await user.tab();
  await waitFor(() =>
    expect(patches).toEqual([{ display_name: "Holiday fund" }]),
  );
  // While the name is saving, the row's switch stays usable: the name doesn't hold it.
  expect(within(offer).getByRole("group", { name: "Rainy day" })).toBe(row);
  expect(shown).toBeEnabled();
  expect(shown).not.toHaveAttribute("aria-disabled");
  release();
  // The row, and the list below, follow the new name.
  expect(
    await within(offer).findByRole("group", { name: "Holiday fund" }),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "Settings for Holiday fund" }),
  ).toBeInTheDocument();
});

test("a role chosen in the offer saves on leaving it, keeps its row in place, and flips its switch", async () => {
  const { puts } = manualAdds();
  show();
  const user = userEvent.setup();
  await addManually(user, "Rainy day");
  const offer = await screen.findByRole("region", { name: OFFER });
  const row = within(offer).getByRole("group", { name: "Rainy day" });
  const shown = within(row).getByRole("switch", { name: "Show in Expenses" });
  expect(shown).not.toBeChecked();
  await user.selectOptions(
    await within(row).findByRole("combobox", { name: /^role$/i }),
    "everyday",
  );
  // The switch waits while the role saves: the role sets it too.
  expect(shown).toHaveAttribute("aria-disabled", "true");
  await user.tab();

  await waitFor(() =>
    expect(puts).toEqual([{ id: "m-new-1", body: { role: "everyday" } }]),
  );
  expect(
    await screen.findByText("Rainy day is now Everyday"),
  ).toBeInTheDocument();
  // The row stays (nothing moves under the pointer), showing the saved role.
  await waitFor(() => expect(shown).toBeChecked());
  expect(within(row).getByRole("combobox", { name: /^role$/i })).toHaveValue(
    "everyday",
  );
  expect(
    within(row).getByRole("link", { name: "Set its buffer in Monthly plan" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("region", { name: OFFER })).toBeInTheDocument();

  // The switch saves on its own, too, once the role has settled.
  await waitFor(() => expect(shown).not.toHaveAttribute("aria-disabled"));
  await user.click(shown);
  await waitFor(() => expect(shown).not.toBeChecked());
});

test("a second manual add joins the offer after the first", async () => {
  manualAdds();
  show();
  const user = userEvent.setup();
  await addManually(user, "Rainy day");
  await screen.findByRole("region", {
    name: "Name your new account and give it a role",
  });
  await addManually(user, "Holiday pot");

  const offer = await screen.findByRole("region", {
    name: "Name your new accounts and give them a role",
  });
  await within(offer).findByRole("group", { name: "Holiday pot" });
  expect(
    within(offer)
      .getAllByRole("group")
      .map((g) => g.getAttribute("aria-label")),
  ).toEqual(["Rainy day", "Holiday pot"]);
});

test("returning from the bank offers that connection's accounts without a role, and leaves focus on the return message", async () => {
  window.history.replaceState(null, "", "/?connected=c1");
  try {
    server.use(
      http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
      accountsHandler(
        [
          bankAccount("b1", "Joint current"),
          bankAccount("b2", "Second current"),
          bankAccount("b3", "Rainy day"), // a reconnect's account with a role already
          bankAccount("x1", "Other bank's", "c2"),
          activeManualAccount,
        ],
        [],
      ),
      http.get("/api/v1/banking/connections", () =>
        HttpResponse.json([connection("c1", 3), connection("c2", 1)]),
      ),
      http.get("/api/v1/plan/settings", () =>
        HttpResponse.json(
          settingsFixture({
            accounts: [
              planAccountFixture({
                account_id: "b1",
                display_name: "Joint current",
                kind: "bank",
              }),
              // b2: not listed by the plan yet
              planAccountFixture({
                account_id: "b3",
                display_name: "Rainy day",
                kind: "bank",
                role: "savings",
                share: "50.00",
              }),
              planAccountFixture({
                account_id: "x1",
                display_name: "Other bank's",
                kind: "bank",
              }),
            ],
          }),
        ),
      ),
    );
    show();
    const offer = await screen.findByRole("region", {
      name: "Name your new accounts and give them a role",
    });
    expect(
      within(offer)
        .getAllByRole("group")
        .map((g) => g.getAttribute("aria-label")),
    ).toEqual(["Joint current", "Second current"]);
    expect(
      within(
        within(offer).getByRole("group", { name: "Joint current" }),
      ).getByText("••••1111 · EUR"),
    ).toBeInTheDocument();

    // After the "Connected to …" message, which keeps focus.
    const returned = screen.getByRole("heading", { name: /connected to/i });
    expect(
      returned.compareDocumentPosition(offer) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(returned).toHaveFocus();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("an account in another currency is offered with the reason it can't take part", async () => {
  window.history.replaceState(null, "", "/?connected=c1");
  try {
    server.use(
      http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
      accountsHandler(
        [{ ...bankAccount("b1", "Dollar current"), currency: "USD" }],
        [],
      ),
      http.get("/api/v1/banking/connections", () =>
        HttpResponse.json([connection("c1", 1)]),
      ),
      http.get("/api/v1/plan/settings", () =>
        HttpResponse.json(
          settingsFixture({
            accounts: [
              planAccountFixture({
                account_id: "b1",
                display_name: "Dollar current",
                kind: "bank",
                currency: "USD",
                eligible: false,
              }),
            ],
          }),
        ),
      ),
    );
    show();
    const offer = await screen.findByRole("region", { name: OFFER });
    const row = within(offer).getByRole("group", { name: "Dollar current" });
    expect(
      await within(row).findByRole("combobox", { name: /^role$/i }),
    ).toBeDisabled();
    expect(within(row).getByText(/in usd/i)).toBeInTheDocument();
    expect(within(row).queryByRole("link")).not.toBeInTheDocument();
    // Show in Expenses doesn't depend on the plan: it is still there.
    expect(
      within(row).getByRole("switch", { name: "Show in Expenses" }),
    ).toBeInTheDocument();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("when the plan's settings can't be read, the offer says so once, can try again, and can still be put away", async () => {
  manualAdds();
  let failing = true;
  server.use(
    http.get("/api/v1/plan/settings", () =>
      failing
        ? HttpResponse.json({ detail: "Plan unavailable" }, { status: 500 })
        : HttpResponse.json(
            settingsFixture({
              accounts: [
                planAccountFixture({
                  account_id: "m-new-1",
                  display_name: "Rainy day",
                }),
              ],
            }),
          ),
    ),
  );
  show();
  const user = userEvent.setup();
  await addManually(user, "Rainy day");
  const offer = await screen.findByRole("region", { name: OFFER });
  const alert = await within(offer).findByRole("alert");
  expect(within(offer).getAllByRole("alert")).toHaveLength(1);
  expect(
    within(offer).getByRole("group", { name: "Rainy day" }),
  ).toBeInTheDocument();

  failing = false;
  await user.click(within(alert).getByRole("button", { name: /try again/i }));
  const row = within(offer).getByRole("group", { name: "Rainy day" });
  expect(
    await within(row).findByRole("combobox", { name: /^role$/i }),
  ).toHaveValue("none");
  expect(within(offer).queryByRole("alert")).not.toBeInTheDocument();

  await user.click(within(offer).getByRole("button", { name: /^done$/i }));
  expect(screen.queryByRole("region", { name: OFFER })).not.toBeInTheDocument();
});

// --- Opening an account's settings from a link (Admin → Monthly plan) ----------------------

function linked(active: unknown[], archived: unknown[] = []) {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    accountsHandler(active, archived),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(
        settingsFixture({
          accounts: [
            planAccountFixture({
              account_id: "m1",
              display_name: "Everyday cash",
              role: "everyday",
              buffer: "20.0000",
            }),
          ],
        }),
      ),
    ),
  );
}

test("?account=<id> opens that account's settings, strips the link, and closing lands on the heading", async () => {
  window.history.replaceState(null, "", "/?account=m1");
  try {
    linked([activeManualAccount]);
    show();
    const dialog = await screen.findByRole("dialog", { name: "Everyday cash" });
    expect(
      await within(dialog).findByRole("combobox", { name: /^role$/i }),
    ).toHaveValue("everyday");
    await waitFor(() => expect(window.location.search).toBe(""));

    const user = userEvent.setup();
    await user.click(
      within(dialog).getAllByRole("button", { name: "Close" }).at(-1)!,
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Accounts" })).toHaveFocus(),
    );
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("?account=<id> puts focus inside the dialog it opens", async () => {
  // jsdom's showModal() stand-in moves no focus; a browser's focuses the dialog's first
  // focusable control. Emulate that here, so the test sees whether anything takes focus
  // away afterwards (the new-accounts offer, the heading).
  const showModal = vi
    .spyOn(HTMLDialogElement.prototype, "showModal")
    .mockImplementation(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
      this.querySelector<HTMLElement>(
        "button, select, input, a[href]",
      )?.focus();
    });
  window.history.replaceState(null, "", "/?account=m1");
  try {
    linked([activeManualAccount]);
    show();
    const dialog = await screen.findByRole("dialog", { name: "Everyday cash" });
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(showModal).toHaveBeenCalled();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  } finally {
    showModal.mockRestore();
    window.history.replaceState(null, "", "/");
  }
});

test.each([
  ["an unknown account", "nope-404"],
  ["an archived account", "arch-1"],
])(
  "?account= for %s opens nothing, says why, and strips the link",
  async (_, id) => {
    window.history.replaceState(null, "", `/?account=${id}`);
    try {
      linked([activeManualAccount], [archivedAccount]);
      show();
      expect(
        await screen.findByText(
          "That account isn’t in the list: it may be archived. Restore it from Archived accounts to change its role.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await waitFor(() => expect(window.location.search).toBe(""));
      // The tab is still usable.
      expect(
        screen.getByRole("button", { name: "Settings for Everyday cash" }),
      ).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  },
);

test("a new crypto wallet takes no role: no offer, a toast that opens Investments instead", async () => {
  manualAdds();
  server.use(
    http.post("/api/v1/accounts", async ({ request }) => {
      const body = (await request.json()) as { display_name: string };
      return HttpResponse.json(
        {
          ...activeManualAccount,
          id: "w-new",
          display_name: body.display_name,
          manual_kind: "crypto_wallet",
          in_expenses: false,
        },
        { status: 201 },
      );
    }),
  );
  show();
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /add manually/i }),
  );
  const dialog = screen.getByRole("dialog", { name: /add a manual account/i });
  await user.type(within(dialog).getByLabelText(/^name$/i), "Cold wallet");
  await user.selectOptions(
    within(dialog).getByLabelText(/^type$/i),
    "crypto_wallet",
  );
  await user.click(
    within(dialog).getByRole("button", { name: /^add account$/i }),
  );

  expect(
    await screen.findByText(
      "Cold wallet added. Record its coins on Investments.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Open Investments" }),
  ).toBeInTheDocument();
  // The one confirmation: no "Saved" beside it.
  expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(screen.queryByRole("region", { name: OFFER })).not.toBeInTheDocument();
});
