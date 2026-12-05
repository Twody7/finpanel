import { screen, waitFor, within } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, summary, txn } from "../fixtures";
import { renderExpenses } from "../testing";
import { tracker } from "@/features/trackers/fixtures";
import { renderTrackerEntries } from "@/features/trackers/testing";

const BAKERY = txn({
  id: "m1",
  description: "Corner Bakery",
  counterparty_name: "Corner Bakery",
  remittance_information: null,
  amount: "-3.5000",
  source: "manual",
});
const BUTCHER = txn({ id: "t2", description: "Village Butcher" });

/** The list as the server has it: Delete takes the entry out, Undo puts it back. */
function serve(rows: { current: ReturnType<typeof txn>[] }) {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page(rows.current)),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: rows.current.length, all: rows.current.length }),
      ),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: 2, unsorted: 2 })),
    ),
  );
}

const menuItems = () =>
  screen.getAllByRole("menuitem").map((i) => i.textContent);

test("only an entry added by hand can be edited or deleted, and it says so", async () => {
  serve({ current: [BAKERY, BUTCHER] });
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  expect(
    within(grid).getByRole("row", { name: /Corner Bakery/ }),
  ).toHaveTextContent("Added by hand");
  expect(
    within(grid).getByRole("row", { name: /Village Butcher/ }),
  ).not.toHaveTextContent("Added by hand");
  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Village Butcher",
    }),
  );
  expect(menuItems()).not.toContain("Edit transaction");
  expect(menuItems()).not.toContain("Delete transaction");
  await user.keyboard("{Escape}");
  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Corner Bakery",
    }),
  );
  // Edited from its view's pencil, never from the menu.
  expect(menuItems()).not.toContain("Edit transaction");
  expect(menuItems().at(-1)).toBe("Delete transaction");
});

test("deleting asks nothing, offers Undo that puts the entry back, and the next row takes the keys", async () => {
  const rows = { current: [BAKERY, BUTCHER] };
  serve(rows);
  const deleted = {
    entry: {
      id: "m1",
      account_id: "a-cgd",
      effective_date: "2026-09-27",
      amount: "-3.5000",
      description: "Corner Bakery",
    },
    previous: [
      {
        id: "m1",
        classification: null,
        category_id: null,
        triage_source: null,
        rule_id: null,
        suggested_rule_id: null,
        transfer_peer_id: null,
        counts_in_month: null,
        counts_in_source: null,
      },
    ],
  };
  let deletes = 0;
  let undeleted: unknown;
  server.use(
    http.delete("/api/v1/transactions/m1", () => {
      deletes += 1;
      rows.current = [BUTCHER];
      return HttpResponse.json(deleted);
    }),
    http.post("/api/v1/transactions/undelete", async ({ request }) => {
      undeleted = await request.json();
      rows.current = [BAKERY, BUTCHER];
      return HttpResponse.json(BAKERY, { status: 201 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Corner Bakery",
    }),
  );
  await user.click(
    screen.getByRole("menuitem", { name: "Delete transaction" }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(
    await screen.findByText("Deleted “Corner Bakery”"),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(within(grid).queryByText("Corner Bakery")).not.toBeInTheDocument(),
  );
  expect(deletes).toBe(1);
  await waitFor(() =>
    expect(
      within(grid).getByRole("row", { name: /Village Butcher/ }),
    ).toContainElement(document.activeElement as HTMLElement),
  );
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undeleted).toEqual(deleted));
  expect(await within(grid).findByText("Corner Bakery")).toBeInTheDocument();
});

test("deleting the only entry a filtered view shows gives the keys to the table", async () => {
  const rows = { current: [BAKERY] };
  serve(rows);
  server.use(
    // The month holds more than this view shows: the table stays, empty.
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 3 })),
    ),
    http.delete("/api/v1/transactions/m1", () => {
      rows.current = [];
      return HttpResponse.json({
        entry: {
          id: "m1",
          account_id: "a-cgd",
          effective_date: "2026-09-27",
          amount: "-3.5000",
          description: "Corner Bakery",
        },
        previous: [],
      });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Corner Bakery",
    }),
  );
  await user.click(
    screen.getByRole("menuitem", { name: "Delete transaction" }),
  );
  await waitFor(() =>
    expect(within(grid).queryByText("Corner Bakery")).not.toBeInTheDocument(),
  );
  await waitFor(() => expect(grid).toHaveFocus());
});

test("a second Delete on an entry whose delete is still on its way sends nothing", async () => {
  const rows = { current: [BAKERY, BUTCHER] };
  serve(rows);
  let deletes = 0;
  server.use(
    http.delete("/api/v1/transactions/m1", async () => {
      deletes += 1;
      await delay(200);
      rows.current = [BUTCHER];
      return HttpResponse.json({
        entry: {
          id: "m1",
          account_id: "a-cgd",
          effective_date: "2026-09-27",
          amount: "-3.5000",
          description: "Corner Bakery",
        },
        previous: [],
      });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const trigger = within(grid).getByRole("button", {
    name: "More actions for Corner Bakery",
  });
  await user.click(trigger);
  await user.click(
    screen.getByRole("menuitem", { name: "Delete transaction" }),
  );
  await user.click(trigger);
  await user.click(
    screen.getByRole("menuitem", { name: "Delete transaction" }),
  );
  expect(
    await screen.findByText("Deleted “Corner Bakery”"),
  ).toBeInTheDocument();
  expect(deletes).toBe(1);
});

test("its view's pencil opens the edit dialog; Cancel goes back to the view, × gives the keys back to the row", async () => {
  serve({ current: [BAKERY, BUTCHER] });
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const row = within(grid).getByRole("row", { name: /Corner Bakery/ });
  await user.click(within(row).getByText("Corner Bakery"));
  const dialog = await screen.findByRole("dialog", { name: "Corner Bakery" });
  await user.click(
    within(dialog).getByRole("button", { name: "Edit transaction" }),
  );
  expect(
    within(dialog).getByRole("heading", { name: "Edit transaction" }),
  ).toBeInTheDocument();
  expect(within(dialog).getByLabelText("Description")).toHaveValue(
    "Corner Bakery",
  );
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(
    within(dialog).getByRole("heading", { name: "Corner Bakery" }),
  ).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(
      within(row).getByRole("combobox", { name: /Category for Corner Bakery/ }),
    ).toHaveFocus(),
  );
});

test("deleting an entry without a date, its Undo brings it back without one", async () => {
  // Invented: Cabin build is followed by its total; the entry is on its own account.
  const roof = txn({
    id: "m9",
    description: "Roof tiles",
    counterparty_name: "Roof tiles",
    remittance_information: null,
    amount: "-60.0000",
    source: "manual",
    account_id: "a-pottery",
    account_name: "Pottery account",
    effective_date: "2026-11-30",
    date_known: false,
    tracker_id: "tr-pottery",
  });
  const deleted = {
    entry: {
      id: "m9",
      account_id: "a-pottery",
      effective_date: "2026-11-30",
      amount: "-60.0000",
      description: "Roof tiles",
      date_known: false,
    },
    previous: [],
  };
  let undeleted: unknown;
  server.use(
    http.delete("/api/v1/transactions/m9", () => HttpResponse.json(deleted)),
    http.post("/api/v1/transactions/undelete", async ({ request }) => {
      undeleted = await request.json();
      return HttpResponse.json(roof, { status: 201 });
    }),
  );
  const { user } = renderTrackerEntries([roof], {
    tracker: tracker({ kind: "out", follow_by: "total" }),
  });
  const grid = await screen.findByRole("grid");
  await user.click(
    within(grid).getByRole("button", { name: "More actions for Roof tiles" }),
  );
  await user.click(
    screen.getByRole("menuitem", { name: "Delete transaction" }),
  );
  expect(await screen.findByText("Deleted “Roof tiles”")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undeleted).toEqual(deleted));
});
