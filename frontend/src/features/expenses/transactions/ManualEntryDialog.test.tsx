import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { problem, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import type { Txn } from "../api";
import { CATEGORIES, summary, txn } from "../fixtures";
import { TRACKER_CATEGORIES, tracker } from "@/features/trackers/fixtures";
import { ManualEntryDialog } from "./ManualEntryDialog";

const account = (o: Record<string, unknown>) => ({
  currency: "EUR",
  archived_at: null,
  in_expenses: true,
  last_synced_at: null,
  ...o,
});

const WALLET = account({
  id: "a-wallet",
  kind: "manual",
  display_name: "Wallet",
});
const EVERYDAY = account({
  id: "a-everyday",
  kind: "bank",
  display_name: "Everyday",
  last_synced_at: "2026-09-30T07:00:00Z",
});
// Neither may be offered: one is hidden from Expenses, the other archived.
const SAVINGS = account({
  id: "a-savings",
  kind: "manual",
  display_name: "Savings jar",
  in_expenses: false,
});
const OLD = account({
  id: "a-old",
  kind: "manual",
  display_name: "Old jar",
  archived_at: "2026-01-01T00:00:00Z",
});
// The bank account first: the default still prefers the one kept by hand.
const ACCOUNTS = [EVERYDAY, WALLET, SAVINGS, OLD];

function renderDialog(
  o: { entry?: Txn; month?: string; accounts?: unknown[] } = {},
) {
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json(o.accounts ?? ACCOUNTS),
    ),
  );
  const onClose = vi.fn();
  render(
    <TestProviders>
      <ManualEntryDialog
        entry={o.entry}
        month={o.month ?? "2026-09"}
        onClose={onClose}
      />
    </TestProviders>,
  );
  return { onClose, user: userEvent.setup() };
}

afterEach(() => vi.useRealTimers());

test("offers only the accounts shown in Expenses, the one kept by hand first", async () => {
  renderDialog();
  const select = await screen.findByLabelText("Account");
  expect(select).toHaveValue("a-wallet");
  expect(select).toHaveFocus();
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toContain(
    "Everyday · EUR",
  );
  expect(
    screen.queryByRole("option", { name: /Savings jar/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("option", { name: /Old jar/ }),
  ).not.toBeInTheDocument();
});

test("never offers a Kraken account, even one still marked shown in Expenses", async () => {
  // Kraken's cash and coins come from Kraken: an entry there would be lost with its key
  // (Ruling 112). Listed first, it would otherwise be the default (not a bank).
  const kraken = account({
    id: "a-kraken",
    kind: "exchange",
    display_name: "Kraken",
  });
  renderDialog({ accounts: [kraken, EVERYDAY, WALLET] });
  const select = await screen.findByLabelText("Account");
  expect(select).toHaveValue("a-wallet");
  expect(
    screen.queryByRole("option", { name: /Kraken/ }),
  ).not.toBeInTheDocument();
});

test("with one shown account, it is named, not chosen, and Description takes focus", async () => {
  renderDialog({ accounts: [EVERYDAY, SAVINGS] });
  const description = await screen.findByLabelText("Description");
  expect(description).toHaveFocus();
  expect(screen.queryByRole("combobox", { name: "Account" })).toBeNull();
  expect(screen.getByText("Account")).toBeInTheDocument();
  expect(screen.getByText("Everyday")).toBeInTheDocument();
});

test("with no account left to add to, the Account field says so and nothing is sent", async () => {
  let posts = 0;
  server.use(
    http.post("/api/v1/transactions", () => {
      posts += 1;
      return HttpResponse.json({}, { status: 201 });
    }),
  );
  // The dialog opened with an account; it was hidden from Expenses since.
  const { onClose, user } = renderDialog({ accounts: [SAVINGS] });
  await user.type(await screen.findByLabelText("Description"), "Corner Bakery");
  await user.type(screen.getByLabelText(/^Amount/), "3.50");
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "No account shows in Expenses any more: turn on “Show in Expenses” in an account’s settings, then add the entry.",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(posts).toBe(0);
});

test("adds a signed entry with its category on the chosen account", async () => {
  let body: unknown;
  server.use(
    http.post("/api/v1/transactions", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(
        txn({
          id: "m1",
          description: "Corner Bakery",
          source: "manual",
          counts_in_month: "2026-09",
        }),
        { status: 201 },
      );
    }),
  );
  const { onClose, user } = renderDialog();
  await screen.findByLabelText("Account");
  await user.type(screen.getByLabelText("Description"), " Corner Bakery ");
  expect(screen.getByRole("button", { name: "Money out" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("group", { name: "Direction" })).toBeInTheDocument();
  await user.type(screen.getByLabelText("Amount (EUR)"), "3,5");
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2026-09-12" },
  });
  await user.selectOptions(screen.getByLabelText("Category"), "c-food");
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  await waitFor(() =>
    expect(body).toEqual({
      account_id: "a-wallet",
      effective_date: "2026-09-12",
      amount: "-3.50",
      description: "Corner Bakery",
      category_id: "c-food",
    }),
  );
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await screen.findByText("Added “Corner Bakery”")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
});

test("money in goes positive, and a bank account warns about its own copy", async () => {
  let body: { amount?: string; category_id?: unknown } | undefined;
  server.use(
    http.post("/api/v1/transactions", async ({ request }) => {
      body = (await request.json()) as typeof body;
      return HttpResponse.json(txn({ id: "m2", source: "manual" }), {
        status: 201,
      });
    }),
  );
  const { user } = renderDialog();
  await user.selectOptions(
    await screen.findByLabelText("Account"),
    "a-everyday",
  );
  // Announced as it appears.
  expect(
    screen
      .getByText(
        "Everyday is synced from your bank. When the bank’s own copy of this entry arrives, delete the one you add here, or it counts twice.",
      )
      .closest('[role="status"]'),
  ).not.toBeNull();
  expect(screen.getByLabelText("Amount (EUR)")).toBeInTheDocument();
  await user.type(screen.getByLabelText("Description"), "Refund from Acme Gym");
  await user.click(screen.getByRole("button", { name: "Money in" }));
  expect(screen.getByRole("button", { name: "Money in" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.type(screen.getByLabelText("Amount (EUR)"), "50");
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  await waitFor(() => expect(body?.amount).toBe("50.00"));
  // Categorise later: no category.
  expect(body?.category_id).toBeNull();
});

test("says what is missing, and refuses a typed sign, before sending anything", async () => {
  let sent = 0;
  server.use(
    http.post("/api/v1/transactions", () => {
      sent += 1;
      return HttpResponse.json(txn(), { status: 201 });
    }),
  );
  const { user } = renderDialog();
  await screen.findByLabelText("Account");
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  expect(screen.getByText("Enter a description.")).toBeInTheDocument();
  expect(
    screen.getByText("Enter an amount like 12.50, without a sign."),
  ).toBeInTheDocument();
  // The first field that needs fixing takes focus.
  expect(screen.getByLabelText("Description")).toHaveFocus();
  // Editing a field clears its own error.
  await user.type(screen.getByLabelText("Description"), "Corner Bakery");
  expect(screen.queryByText("Enter a description.")).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("Amount (EUR)"), "-3.50");
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  expect(
    screen.getByText("Enter an amount like 12.50, without a sign."),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Amount (EUR)")).toHaveFocus();
  await user.clear(screen.getByLabelText("Amount (EUR)"));
  await user.type(screen.getByLabelText("Amount (EUR)"), "3.50");
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2999-01-01" },
  });
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  expect(
    screen.getByText("Choose today or an earlier date."),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Date")).toHaveFocus();
  expect(sent).toBe(0);
});

test("typing an invalid amount shows no error until Add transaction", async () => {
  // The owner's rule: errors show on blur or submit, never mid-typing ("27." on the way to
  // "27.50", or a sign typed by habit).
  const { user } = renderDialog();
  await screen.findByLabelText("Account");
  const amount = screen.getByLabelText("Amount (EUR)");
  await user.type(amount, "-27.");
  expect(
    screen.queryByText("Enter an amount like 12.50, without a sign."),
  ).not.toBeInTheDocument();
  expect(amount).toHaveAttribute("aria-invalid", "false");
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  expect(
    screen.getByText("Enter an amount like 12.50, without a sign."),
  ).toBeInTheDocument();
  expect(amount).toHaveAttribute("aria-invalid", "true");
});

test("a refusal from the server shows in the dialog, which keeps what was typed", async () => {
  server.use(
    http.post("/api/v1/transactions", () =>
      problem(
        422,
        "imported_month",
        "Months before 2025-10 come from a spreadsheet import, so entries can't be added to them",
      ),
    ),
  );
  const { onClose, user } = renderDialog();
  await screen.findByLabelText("Account");
  await user.type(screen.getByLabelText("Description"), "Corner Bakery");
  await user.type(screen.getByLabelText("Amount (EUR)"), "3.50");
  await user.click(screen.getByRole("button", { name: "Add transaction" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Months before 2025-10 come from a spreadsheet import, so entries can't be added to them",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Description")).toHaveValue("Corner Bakery");
  expect(screen.getByLabelText("Amount (EUR)")).toHaveValue("3.50");
});

test.each([
  // What the list shows is cleaned up; the person edits what they typed.
  { typed: "1234", shown: "" },
  { typed: "CRDT Shop", shown: "Shop" },
])(
  "editing starts from the description as typed ($typed)",
  async ({ typed, shown }) => {
    renderDialog({
      entry: txn({
        id: "m1",
        source: "manual",
        description: shown,
        counterparty_name: typed,
        remittance_information: null,
      }),
    });
    expect(await screen.findByLabelText("Description")).toHaveValue(typed);
  },
);

test("edits an entry, with an Undo that puts back its fields and its outcome", async () => {
  const calls: { method: string; body: unknown }[] = [];
  const before = {
    effective_date: "2026-09-12",
    amount: "-3.5000",
    description: "Corner Bakery",
  };
  const previous = [
    {
      id: "m1",
      classification: "categorised",
      category_id: "c-food",
      triage_source: "rule",
      rule_id: "r1",
      suggested_rule_id: null,
      transfer_peer_id: null,
      counts_in_month: null,
      counts_in_source: null,
    },
  ];
  server.use(
    http.patch("/api/v1/transactions/m1", async ({ request }) => {
      calls.push({ method: "PATCH", body: await request.json() });
      return HttpResponse.json({
        entry: txn({
          id: "m1",
          description: "Corner Bakery",
          source: "manual",
        }),
        before,
        previous,
      });
    }),
    http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
      calls.push({ method: "RESTORE", body: await request.json() });
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = renderDialog({
    entry: txn({
      id: "m1",
      source: "manual",
      description: "Corner Bakery",
      counterparty_name: "Corner Bakery",
      amount: "-3.5000",
      effective_date: "2026-09-12",
      account_name: "Wallet",
    }),
  });
  expect(
    await screen.findByRole("heading", { name: "Edit transaction" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Wallet")).toBeInTheDocument();
  expect(
    screen.getByText(
      "To move it to another account, delete it and add it there.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Category")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Description")).toHaveFocus();
  expect(screen.getByRole("button", { name: "Money out" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const amount = screen.getByLabelText("Amount (EUR)");
  expect(amount).toHaveValue("3.50");
  await user.clear(amount);
  await user.type(amount, "4.2");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls[0]).toEqual({
      method: "PATCH",
      body: {
        effective_date: "2026-09-12",
        amount: "-4.20",
        description: "Corner Bakery",
      },
    }),
  );
  expect(await screen.findByText("Saved “Corner Bakery”")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(calls.slice(1)).toEqual([
      { method: "PATCH", body: before },
      { method: "RESTORE", body: { previous } },
    ]),
  );
});

test("the date starts on the 1st of an earlier month being viewed", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 14) });
  renderDialog({ month: "2026-08" });
  expect(await screen.findByLabelText("Date")).toHaveValue("2026-08-01");
});

test("the date starts today in the current month", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 14) });
  renderDialog({ month: "2026-10" });
  expect(await screen.findByLabelText("Date")).toHaveValue("2026-10-14");
});

test("the date starts today in a month that was imported as totals", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 14) });
  server.use(
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ month: "2025-03", source: "imported" })),
    ),
  );
  renderDialog({ month: "2025-03" });
  await waitFor(() =>
    expect(screen.getByLabelText("Date")).toHaveValue("2026-10-14"),
  );
});

test("in Expenses the category select groups each active tracker's categories under its name", async () => {
  server.use(
    http.get("/api/v1/trackers", () =>
      HttpResponse.json([
        tracker({ id: "tr-pottery", name: "Pottery stall" }),
        tracker({
          id: "tr-cabin",
          name: "Cabin build",
          sort_order: 1,
          archived_at: "2026-01-01T00:00:00Z",
        }),
      ]),
    ),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
  );
  renderDialog();
  const select = await screen.findByLabelText("Category");
  const group = await within(select).findByRole("group", {
    name: "Pottery stall",
  });
  expect(within(group).getByRole("option", { name: "🧱 Clay" })).toBeTruthy();
  // An archived tracker's categories are not offered.
  expect(
    within(select).queryByRole("option", { name: /Timber/ }),
  ).not.toBeInTheDocument();
  expect(within(select).getByRole("option", { name: /Food/ })).toBeTruthy();
});
