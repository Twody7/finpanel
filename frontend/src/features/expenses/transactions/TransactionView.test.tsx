import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { delay, http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, summary, txn } from "../fixtures";
import { renderExpenses } from "../testing";
import { tracker, TRACKER_CATEGORIES } from "@/features/trackers/fixtures";
import { CATEGORIES } from "../fixtures";
import { renderTrackerEntries } from "@/features/trackers/testing";

// jsdom lays nothing out: the toolbar's measured width is set here, wide.
vi.mock("@/shared/useElementWidth", async (original) => ({
  ...(await original<typeof import("@/shared/useElementWidth")>()),
  useElementWidth: () => [() => {}, 4000] as const,
}));

const GROCER = txn({ id: "t1", description: "Corner Grocer" });
const EDP = txn({
  id: "t3",
  description: "EDP",
  amount: "-61.0200",
  remittance_information: "EDP",
  classification: "categorised",
  category_id: "c-food",
  triage_source: "rule",
  rule: { id: "r1", pattern: "edp" },
});
const PENDING = txn({
  id: "t4",
  description: "Card purchase",
  status: "pending",
  booking_date: null,
});
const BAKERY = txn({
  id: "m1",
  description: "Corner Bakery",
  counterparty_name: "Corner Bakery",
  remittance_information: null,
  amount: "-3.5000",
  source: "manual",
  account_name: "Wallet",
});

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

/** The value the view's list gives `label`, as text. */
function detail(dialog: HTMLElement, label: string) {
  const term = within(dialog)
    .getAllByRole("term")
    .find((t) => t.textContent === label);
  if (!term) throw new Error(`No "${label}" in the view`);
  return term.nextElementSibling as HTMLElement;
}
const terms = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("term")
    .map((t) => t.textContent);

async function grid() {
  return screen.findByRole("grid", { name: "Transactions" });
}
/** Escape on an open dialog: jsdom has no `cancel` of its own. */
const escape = (dialog: HTMLElement) =>
  fireEvent(dialog, new Event("cancel", { cancelable: true }));

const rowOf = (g: HTMLElement, name: string) =>
  within(g).getByRole("row", { name: new RegExp(name) });

describe("a click on a row opens its view", () => {
  test("its description, date, amount and By rule cells open it, with the row's facts", async () => {
    serve({ current: [GROCER, EDP] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(
      within(rowOf(g, "Corner Grocer")).getByText("Corner Grocer"),
    );
    const view = await screen.findByRole("dialog", { name: "Corner Grocer" });
    expect(within(view).getByText("CGD")).toBeInTheDocument();
    expect(within(view).getByText("−€42.10")).toBeInTheDocument();
    expect(terms(view)).toEqual(["Date", "Category", "Bank’s text"]);
    expect(detail(view, "Date")).toHaveTextContent(/Sun,? 27 Sept? 2026/);
    expect(detail(view, "Category")).toHaveTextContent("To categorise");
    expect(detail(view, "Bank’s text")).toHaveTextContent(
      "COMPRA 4421 CORNER GROCER",
    );
    // From the bank: no pencil, and a note saying why.
    expect(
      within(view).getByText(
        "From the bank: its date, description and amount can't be changed.",
      ),
    ).toBeInTheDocument();
    expect(
      within(view).queryByRole("button", { name: "Edit transaction" }),
    ).not.toBeInTheDocument();
    // Nothing to edit, so the heading has focus.
    expect(
      within(view).getByRole("heading", { name: "Corner Grocer" }),
    ).toHaveFocus();
    await user.click(within(view).getByRole("button", { name: "Close" }));

    const edp = rowOf(g, "EDP");
    for (const cell of [1, 4, 6]) {
      await user.click(within(edp).getAllByRole("gridcell")[cell]!);
      const v = await screen.findByRole("dialog", { name: "EDP" });
      await user.click(within(v).getByRole("button", { name: "Close" }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    }
  });

  test("a rule's row names its category and the rule that set it", async () => {
    serve({ current: [EDP] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(within(rowOf(g, "EDP")).getByText("EDP"));
    const view = await screen.findByRole("dialog", { name: "EDP" });
    expect(detail(view, "Category")).toHaveTextContent("🍽️Food");
    expect(detail(view, "Set by")).toHaveTextContent("Rule “edp”");
    // The bank's text says no more than the description: left out.
    expect(terms(view)).not.toContain("Bank’s text");
  });

  test("an entry moved to another month, and one paired as a transfer, say so", async () => {
    const moved = txn({
      id: "t5",
      description: "Rent",
      counts_in_month: "2026-10",
      counts_in_source: "manual",
      counted_elsewhere: true,
    });
    const paired = txn({
      id: "t6",
      description: "To savings",
      amount: "-100.0000",
      classification: "transfer",
      triage_source: "transfer_match",
      transfer_peer: {
        id: "p1",
        account_name: "Savings",
        amount: "100.0000",
        currency: "EUR",
        effective_date: "2026-09-28",
      },
    });
    serve({ current: [moved, paired] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(within(rowOf(g, "Rent")).getByText("Rent"));
    let view = await screen.findByRole("dialog", { name: "Rent" });
    expect(detail(view, "Counts in")).toHaveTextContent(
      "October · set by hand",
    );
    await user.click(within(view).getByRole("button", { name: "Close" }));
    await user.click(within(rowOf(g, "To savings")).getByText("To savings"));
    view = await screen.findByRole("dialog", { name: "To savings" });
    // Named once: the Category line says what it is, the Transfer line its other side.
    expect(detail(view, "Category")).toHaveTextContent(/^Internal transfer$/);
    expect(detail(view, "Set by")).toHaveTextContent("Matched automatically");
    expect(detail(view, "Transfer")).toHaveTextContent(
      "Paired with Savings · +€100.00 · 28 Sept",
    );
  });

  test("a rule whose name hasn't come back yet reads Rule", async () => {
    serve({ current: [{ ...EDP, rule: null }] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(within(rowOf(g, "EDP")).getByText("EDP"));
    const view = await screen.findByRole("dialog", { name: "EDP" });
    expect(detail(view, "Set by")).toHaveTextContent(/^Rule$/);
  });

  test("a click while rows are selected opens the view and keeps the selection", async () => {
    serve({ current: [GROCER, EDP] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    const box = within(g).getByRole("checkbox", { name: "Select EDP" });
    await user.click(box);
    await user.click(
      within(rowOf(g, "Corner Grocer")).getByText("Corner Grocer"),
    );
    const view = await screen.findByRole("dialog", { name: "Corner Grocer" });
    expect(box).toBeChecked();
    await user.click(within(view).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(box).toBeChecked();
  });

  test("an open view follows its row when the list reads it again", async () => {
    const rows = { current: [GROCER] };
    serve(rows);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all", {
      queryClient,
    });
    const g = await grid();
    await user.click(
      within(rowOf(g, "Corner Grocer")).getByText("Corner Grocer"),
    );
    const view = await screen.findByRole("dialog", { name: "Corner Grocer" });
    expect(detail(view, "Category")).toHaveTextContent("To categorise");
    // Another tab categorised it.
    rows.current = [
      { ...GROCER, classification: "categorised", category_id: "c-food" },
    ];
    await queryClient.invalidateQueries({ queryKey: ["expenses"] });
    await waitFor(() =>
      expect(detail(view, "Category")).toHaveTextContent("🍽️Food"),
    );
  });

  test("a pending entry says the bank is still processing it, and why", async () => {
    serve({ current: [PENDING] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(
      within(rowOf(g, "Card purchase")).getByText("Card purchase"),
    );
    const view = await screen.findByRole("dialog", { name: "Card purchase" });
    expect(within(view).getByText("Bank still processing")).toBeInTheDocument();
    expect(
      within(view).getByText(
        "The bank is still processing this. You can categorise it once it’s done — the amount may change, or it may disappear.",
      ),
    ).toBeInTheDocument();
    expect(within(view).queryByText(/From the bank/)).not.toBeInTheDocument();
  });

  test("its control cells don't open it: the checkbox, web search, picker and ⋯", async () => {
    serve({ current: [GROCER] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    const row = rowOf(g, "Corner Grocer");
    const cells = within(row).getAllByRole("gridcell");
    // A near miss in the checkbox cell gives the row the keyboard, nothing more.
    await user.click(cells[0]!);
    expect(
      within(row).getByRole("combobox", { name: /Category for Corner Grocer/ }),
    ).toHaveFocus();
    await user.click(cells[2]!);
    await user.click(within(row).getByRole("checkbox"));
    await user.click(cells[5]!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(
      within(row).getByRole("combobox", { name: /Category for Corner Grocer/ }),
    );
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(
      within(row).getByRole("button", {
        name: "More actions for Corner Grocer",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("a drag that selects a description's text doesn't open it", async () => {
    serve({ current: [GROCER] });
    renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    const text = within(rowOf(g, "Corner Grocer")).getByText("Corner Grocer");
    fireEvent.mouseDown(text, { clientX: 10, clientY: 10 });
    fireEvent.click(text, { clientX: 60, clientY: 10 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("the keyboard", () => {
  test("O opens the active row, Enter still categorises, and × gives the keys back to the row", async () => {
    serve({ current: [GROCER, PENDING] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    await waitFor(() => expect(box).toHaveFocus());
    expect(box).toHaveAttribute("aria-keyshortcuts", "O");
    await user.keyboard("{Enter}");
    expect(box).toHaveAttribute("aria-expanded", "true");
    // Inside the open picker a letter filters.
    await user.keyboard("o");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.keyboard("o");
    const view = await screen.findByRole("dialog", { name: "Corner Grocer" });
    await user.click(within(view).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(box).toHaveFocus());
    expect(box.closest("tr")!.className).toMatch(/inset_3px/);
    // A pending row opens too, from its chip.
    await user.keyboard("{ArrowDown}");
    const chip = screen
      .getByText("Bank still processing")
      .closest("[tabindex]") as HTMLElement;
    await waitFor(() => expect(chip).toHaveFocus());
    expect(chip).toHaveAttribute("aria-keyshortcuts", "O");
    await user.keyboard("O");
    expect(
      await screen.findByRole("dialog", { name: "Card purchase" }),
    ).toBeInTheDocument();
    escape(screen.getByRole("dialog"));
    await waitFor(() => expect(chip).toHaveFocus());
  });
});

describe("an entry added by hand", () => {
  test("its view has a pencil that edits it in place; Escape goes back to the view", async () => {
    serve({ current: [BAKERY, GROCER] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(
      within(rowOf(g, "Corner Bakery")).getByText("Corner Bakery"),
    );
    const view = await screen.findByRole("dialog", { name: "Corner Bakery" });
    expect(
      within(view).getByText("Added by hand · Wallet"),
    ).toBeInTheDocument();
    expect(within(view).queryByText(/From the bank/)).not.toBeInTheDocument();
    const pencil = within(view).getByRole("button", {
      name: "Edit transaction",
    });
    expect(pencil).toHaveFocus();
    await user.click(pencil);
    expect(
      within(view).getByRole("heading", { name: "Edit transaction" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(view).getByLabelText("Description")).toHaveValue(
      "Corner Bakery",
    );
    escape(view);
    expect(
      within(view).getByRole("heading", { name: "Corner Bakery" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(view).getByRole("button", { name: "Edit transaction" }),
      ).toHaveFocus(),
    );
  });

  test("Save goes back to the view, showing what was saved", async () => {
    const rows = { current: [BAKERY, GROCER] };
    serve(rows);
    const saved = { ...BAKERY, description: "Corner Bakery & Café" };
    server.use(
      // The list reads again slowly: the view must not wait for it, nor show the old copy.
      http.get("/api/v1/transactions", async () => {
        if (rows.current[0] === saved) await delay(300);
        return HttpResponse.json(page(rows.current));
      }),
      http.patch("/api/v1/transactions/m1", () => {
        rows.current = [saved, GROCER];
        return HttpResponse.json({
          entry: saved,
          before: {
            effective_date: "2026-09-27",
            amount: "-3.5000",
            description: "Corner Bakery",
            date_known: true,
          },
          previous: [],
        });
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(
      within(rowOf(g, "Corner Bakery")).getByText("Corner Bakery"),
    );
    const view = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await user.click(
      within(view).getByRole("button", { name: "Edit transaction" }),
    );
    const description = within(view).getByLabelText("Description");
    await user.clear(description);
    await user.type(description, "Corner Bakery & Café");
    await user.click(within(view).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        within(view).queryByRole("heading", { name: "Edit transaction" }),
      ).not.toBeInTheDocument(),
    );
    expect(
      within(view).getByRole("heading", { name: "Corner Bakery & Café" }),
    ).toBeInTheDocument();
    expect(within(g).getByText("Corner Bakery")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(view).getByRole("button", { name: "Edit transaction" }),
      ).toHaveFocus(),
    );
    // Once the list has it too, the view still reads the saved values.
    await within(g).findByText("Corner Bakery & Café");
    expect(
      within(view).getByRole("heading", { name: "Corner Bakery & Café" }),
    ).toBeInTheDocument();
  });

  test("an edit that moves it to another month keeps the saved copy in the view", async () => {
    const rows = { current: [BAKERY, GROCER] };
    serve(rows);
    const saved = {
      ...BAKERY,
      effective_date: "2026-10-03",
      booking_date: "2026-10-03",
      counts_in_month: "2026-10",
    };
    server.use(
      http.patch("/api/v1/transactions/m1", () => {
        rows.current = [GROCER];
        return HttpResponse.json({
          entry: saved,
          before: {
            effective_date: "2026-09-27",
            amount: "-3.5000",
            description: "Corner Bakery",
            date_known: true,
          },
          previous: [],
        });
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(
      within(rowOf(g, "Corner Bakery")).getByText("Corner Bakery"),
    );
    const view = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await user.click(
      within(view).getByRole("button", { name: "Edit transaction" }),
    );
    await user.click(within(view).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(detail(view, "Date")).toHaveTextContent(/3 Oct 2026/),
    );
    await waitFor(() =>
      expect(within(g).queryByText("Corner Bakery")).not.toBeInTheDocument(),
    );
    expect(detail(view, "Date")).toHaveTextContent(/3 Oct 2026/);
    // Closed, the keys go to the row now at its place.
    await user.click(within(view).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Category for Corner Grocer/ }),
      ).toHaveFocus(),
    );
  });

  test("its ⋯ menu has no Edit transaction and no View", async () => {
    serve({ current: [BAKERY] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const g = await grid();
    await user.click(
      within(g).getByRole("button", { name: "More actions for Corner Bakery" }),
    );
    const names = screen.getAllByRole("menuitem").map((i) => i.textContent);
    expect(names).not.toContain("Edit transaction");
    expect(names).not.toContain("View");
    expect(names).toContain("Delete transaction");
  });
});

describe("on a tracker's page", () => {
  test("an entry without a date reads No date, and names the tracker whose account it is on", async () => {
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
    const { user } = renderTrackerEntries([roof], {
      tracker: tracker({ kind: "out", follow_by: "total" }),
    });
    const g = await screen.findByRole("grid");
    await user.click(await within(g).findByText("Roof tiles"));
    const view = await screen.findByRole("dialog", { name: "Roof tiles" });
    expect(
      within(view).getByText("Added by hand · Pottery account · Pottery stall"),
    ).toBeInTheDocument();
    expect(detail(view, "Date")).toHaveTextContent("No date");
    expect(detail(view, "Category")).toHaveTextContent("No category");
    expect(
      within(view).getByRole("button", { name: "Edit transaction" }),
    ).toBeInTheDocument();
  });
});

test("in Expenses, a tracker's category that counts nowhere says so", async () => {
  const sale = txn({
    id: "t7",
    description: "Bowl sale",
    amount: "25.0000",
    classification: "categorised",
    category_id: "c-sales",
  });
  serve({ current: [sale] });
  server.use(
    http.get("/api/v1/trackers", () => HttpResponse.json([tracker()])),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const g = await grid();
  await user.click(within(rowOf(g, "Bowl sale")).getByText("Bowl sale"));
  const view = await screen.findByRole("dialog", { name: "Bowl sale" });
  const category = detail(view, "Category");
  expect(category).toHaveTextContent("Pottery stall › Sales");
  expect(within(category).getByText("Not counted")).toBeInTheDocument();
  expect(category).toHaveTextContent(
    "+€25.00 · in Pottery stall only, not in Expenses’ totals",
  );
  // Not counted: never green.
  expect(within(view).getByText("+€25.00")).not.toHaveClass("text-success");
});
