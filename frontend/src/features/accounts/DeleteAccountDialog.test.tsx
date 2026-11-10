import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { DeleteAccountDialog } from "./DeleteAccountDialog";
import type { Account } from "./useAccounts";

const manual = {
  id: "m1",
  kind: "manual",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: "Everyday account",
  provider_name: null,
  product: null,
  iban_tail: null,
  currency: "EUR",
  manual_kind: "other",
  in_expenses: true,
  owner_child_id: null,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: null,
  last_sync_status: null,
  last_sync_error: null,
  archived_at: null,
  transaction_count: 0,
  balance: null,
} satisfies Account;

const bank = {
  ...manual,
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Example Bank",
  connection_status: "active",
  display_name: "Current account",
} satisfies Account;

function impact(items: { key: string; count: number }[]) {
  return http.get("/api/v1/accounts/:id/deletion", ({ params }) =>
    HttpResponse.json({
      account_id: params.id,
      display_name: "x",
      items,
    }),
  );
}

const FULL = [
  { key: "transactions", count: 1284 },
  { key: "balances", count: 37 },
  { key: "paired_transfers", count: 0 },
  { key: "plan_role", count: 1 },
  { key: "plan_checklist_lines", count: 6 },
  { key: "closed_month_rows", count: 5 },
];

function setup(
  account: Account = manual,
  handlers: { onDeleted?: () => void; onArchived?: () => void } = {},
) {
  const onClose = vi.fn();
  const onDeleted = handlers.onDeleted ?? vi.fn();
  const onArchived = handlers.onArchived ?? vi.fn();
  render(
    <DeleteAccountDialog
      account={account}
      onClose={onClose}
      onDeleted={onDeleted}
      onArchived={onArchived}
    />,
    { wrapper: TestProviders },
  );
  return { onClose, onDeleted, onArchived };
}

const confirmField = () =>
  screen.getByRole("textbox", { name: /type .* to confirm/i });
const deleteButton = () =>
  screen.getByRole("button", { name: /^delete account$/i });

test("lists what goes with the account, hiding zero counts", async () => {
  server.use(impact(FULL));
  setup();
  expect(
    screen.getByRole("dialog", { name: "Delete Everyday account?" }),
  ).toBeInTheDocument();
  const list = await screen.findByRole("list", {
    name: /deleting it also removes/i,
  });
  expect(within(list).getByText("1,284 transactions")).toBeInTheDocument();
  expect(within(list).getByText("37 balance records")).toBeInTheDocument();
  // Where each part is set again: the role on the Accounts tab, the figures in Admin.
  expect(
    within(list).getByText(
      "Its role in the Monthly plan. Give the role to another account on the Accounts tab, then set its buffer or share in Admin → Monthly plan so the shares add up to 100% again.",
    ),
  ).toBeInTheDocument();
  expect(
    within(list).getByText("6 lines in Monthly plan checklists"),
  ).toBeInTheDocument();
  expect(
    within(list).getByText("Its balance in 5 closed months"),
  ).toBeInTheDocument();
  expect(within(list).queryByText(/paired/i)).not.toBeInTheDocument();
});

test("names the investment holdings and entries that go with a broker's account", async () => {
  server.use(
    impact([
      { key: "balances", count: 2 },
      { key: "holdings", count: 3 },
      { key: "investment_entries", count: 14 },
    ]),
  );
  setup();
  const list = await screen.findByRole("list", {
    name: /deleting it also removes/i,
  });
  expect(within(list).getByText("3 investment holdings")).toBeInTheDocument();
  expect(
    within(list).getByText(
      "14 buys, sales and unit edits in the investments history. The investments figures are worked out again without them, closed months included.",
    ),
  ).toBeInTheDocument();
  // Known keys: never the generic "other records" sentence.
  expect(within(list).queryByText(/other records/)).not.toBeInTheDocument();
});

test("a count of one reads as singular", async () => {
  server.use(
    impact([
      { key: "transactions", count: 1 },
      { key: "paired_transfers", count: 1 },
    ]),
  );
  setup();
  expect(await screen.findByText("1 transaction")).toBeInTheDocument();
  expect(
    screen.getByText(/1 transfer paired with another account/i),
  ).toBeInTheDocument();
});

test("with nothing else recorded it says so instead of an empty list", async () => {
  server.use(impact(FULL.map((i) => ({ ...i, count: 0 }))));
  setup();
  expect(
    await screen.findByText("Nothing else is recorded for this account."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});

test("a key the UI does not know is still listed", async () => {
  server.use(impact([{ key: "future_thing", count: 3 }]));
  setup();
  expect(
    await screen.findByText("3 other records (future_thing)"),
  ).toBeInTheDocument();
});

test("while counts load Delete stays disabled even with the right name typed", async () => {
  server.use(
    http.get("/api/v1/accounts/:id/deletion", async () => {
      await new Promise(() => {});
    }),
  );
  const user = userEvent.setup();
  setup();
  expect(
    screen.getByText("Checking what this account holds"),
  ).toBeInTheDocument();
  expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  await user.type(confirmField(), "Everyday account");
  expect(deleteButton()).toBeDisabled();
});

test("a failed count load says so, offers Check again and keeps Delete disabled", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/accounts/:id/deletion", ({ params }) => {
      calls += 1;
      if (calls === 1) {
        return HttpResponse.json(
          {
            type: "https://finpanel.dev/problems/x",
            title: "x",
            status: 500,
            detail: "The server is busy.",
          },
          { status: 500 },
        );
      }
      return HttpResponse.json({
        account_id: params.id,
        display_name: "x",
        items: [{ key: "transactions", count: 2 }],
      });
    }),
  );
  const user = userEvent.setup();
  setup();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/couldn't check what this account holds/i);
  expect(alert).toHaveTextContent("The server is busy.");
  await user.type(confirmField(), "Everyday account");
  expect(deleteButton()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /check again/i }));
  expect(await screen.findByText("2 transactions")).toBeInTheDocument();
  expect(deleteButton()).toBeEnabled();
});

test("the name is matched ignoring case and outer spaces, and sent as typed", async () => {
  let sent: string | null = null;
  server.use(
    impact(FULL),
    http.delete("/api/v1/accounts/:id", ({ request }) => {
      sent = new URL(request.url).searchParams.get("confirm_name");
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  setup();
  await screen.findByText("1,284 transactions");
  await user.type(confirmField(), "everyday x");
  expect(deleteButton()).toBeDisabled();
  await user.clear(confirmField());
  await user.type(confirmField(), "  everyday ACCOUNT  ");
  expect(deleteButton()).toBeEnabled();
  await user.click(deleteButton());
  await waitFor(() => expect(sent).toBe("  everyday ACCOUNT  "));
});

test("focus starts on the confirm field and Enter deletes only on a match", async () => {
  let deletes = 0;
  server.use(
    impact(FULL),
    http.delete("/api/v1/accounts/:id", () => {
      deletes += 1;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  setup();
  await screen.findByText("1,284 transactions");
  await waitFor(() => expect(confirmField()).toHaveFocus());
  await user.keyboard("{Enter}");
  expect(deletes).toBe(0);
  await user.type(confirmField(), "Everyday account{Enter}");
  await waitFor(() => expect(deletes).toBe(1));
});

test("a delete announces itself once and hands over to the host", async () => {
  server.use(
    impact(FULL),
    http.delete(
      "/api/v1/accounts/:id",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  const user = userEvent.setup();
  const { onDeleted } = setup();
  await screen.findByText("1,284 transactions");
  await user.type(confirmField(), "Everyday account");
  await user.click(deleteButton());
  await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  expect(
    await screen.findByText("Everyday account deleted"),
  ).toBeInTheDocument();
});

test("a server error stays inside the dialog, keeps the typed name and raises no toast", async () => {
  server.use(
    impact(FULL),
    http.delete("/api/v1/accounts/:id", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/confirm-name-mismatch",
          title: "Name does not match",
          status: 422,
          detail: "Type the name exactly as shown to confirm the deletion.",
        },
        { status: 422 },
      ),
    ),
  );
  const user = userEvent.setup();
  const { onDeleted } = setup();
  await screen.findByText("1,284 transactions");
  await user.type(confirmField(), "Everyday account");
  await user.click(deleteButton());
  const alerts = await screen.findAllByRole("alert");
  expect(
    alerts.some((a) => /exactly as shown/i.test(a.textContent ?? "")),
  ).toBe(true);
  expect(onDeleted).not.toHaveBeenCalled();
  expect(confirmField()).toHaveValue("Everyday account");
  // One announcement: the alert in the dialog. A toast would be a second.
  expect(screen.getAllByText(/exactly as shown/i)).toHaveLength(1);
});

test("Archive instead archives (not deletes) and says so", async () => {
  let archived = 0;
  let deleted = 0;
  server.use(
    impact(FULL),
    http.post("/api/v1/accounts/:id/archive", () => {
      archived += 1;
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete("/api/v1/accounts/:id", () => {
      deleted += 1;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  const { onArchived } = setup();
  await user.click(screen.getByRole("button", { name: /archive instead/i }));
  await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
  expect(archived).toBe(1);
  expect(deleted).toBe(0);
  expect(
    await screen.findByText("Everyday account archived"),
  ).toBeInTheDocument();
});

test("an archived account is not offered Archive instead", async () => {
  server.use(impact(FULL));
  setup({ ...manual, archived_at: "2026-09-01T00:00:00Z" });
  await screen.findByText("1,284 transactions");
  expect(
    screen.queryByRole("button", { name: /archive instead/i }),
  ).not.toBeInTheDocument();
});

test("a bank account on a live connection warns that reconnecting may bring it back", async () => {
  server.use(impact(FULL));
  setup(bank);
  expect(
    await screen.findByText(/Example Bank is still connected/i),
  ).toBeInTheDocument();
});

test("a bank account on a disconnected connection does not", async () => {
  server.use(impact(FULL));
  setup({ ...bank, connection_status: "revoked" });
  await screen.findByText("1,284 transactions");
  expect(screen.queryByText(/still connected/i)).not.toBeInTheDocument();
});

test("after a successful delete the dialog never flashes a count-load error", async () => {
  let deleted = false;
  server.use(
    http.get("/api/v1/accounts/:id/deletion", ({ params }) =>
      deleted
        ? HttpResponse.json(
            {
              type: "https://finpanel.dev/problems/not-found",
              title: "Not found",
              status: 404,
              detail: "No such account.",
            },
            { status: 404 },
          )
        : HttpResponse.json({
            account_id: params.id,
            display_name: "x",
            items: FULL,
          }),
    ),
    http.delete("/api/v1/accounts/:id", () => {
      deleted = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  const { onDeleted } = setup();
  await screen.findByText("1,284 transactions");
  await user.type(confirmField(), "Everyday account");
  await user.click(deleteButton());
  await waitFor(() => expect(onDeleted).toHaveBeenCalled());
  expect(screen.queryByText(/couldn't check/i)).not.toBeInTheDocument();
});

test("Archive instead on a Kraken account with a key says finpanel forgets the key", async () => {
  server.use(impact(FULL));
  const kraken = {
    ...manual,
    id: "k1",
    kind: "exchange",
    manual_kind: null,
    in_expenses: false,
    connection_status: "active",
    display_name: "Kraken",
  } satisfies Account;
  setup(kraken);
  expect(
    await screen.findByText(
      "Only want it out of the way? Archive it instead: it keeps its history and you can restore it. finpanel forgets its Kraken key.",
    ),
  ).toBeInTheDocument();
});

test("Archive instead on a disconnected Kraken account says nothing of a key", async () => {
  server.use(impact(FULL));
  setup({
    ...manual,
    id: "k1",
    kind: "exchange",
    manual_kind: null,
    connection_status: "revoked",
    display_name: "Kraken",
  });
  expect(
    await screen.findByText(
      "Only want it out of the way? Archive it instead: it keeps its history and you can restore it.",
    ),
  ).toBeInTheDocument();
});

test("a crypto wallet's delete says only that it can't be undone: it has no transactions", async () => {
  server.use(
    impact([
      { key: "transactions", count: 0 },
      { key: "balances", count: 0 },
      { key: "holdings", count: 1 },
      { key: "investment_entries", count: 2 },
    ]),
  );
  setup({
    ...manual,
    display_name: "Cold wallet",
    manual_kind: "crypto_wallet",
    in_expenses: false,
  });
  const list = await screen.findByRole("list", {
    name: /deleting it also removes/i,
  });
  expect(within(list).getByText("1 investment holding")).toBeInTheDocument();
  expect(screen.queryByText(/leave Expenses/)).not.toBeInTheDocument();
  expect(screen.getByText("This can't be undone.")).toBeInTheDocument();
  // Archive instead stays.
  expect(
    screen.getByRole("button", { name: "Archive instead" }),
  ).toBeInTheDocument();
});
