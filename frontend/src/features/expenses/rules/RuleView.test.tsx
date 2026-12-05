import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { formatMoney } from "@/shared/format";
import { CATEGORIES, page, txn } from "../fixtures";
import { renderExpenses } from "../testing";
import { TRACKER_CATEGORIES, tracker } from "@/features/trackers/fixtures";

// Invented rules: a grocer and an energy supplier.
const rule = (o: Record<string, unknown> = {}) => ({
  id: "r1",
  pattern: "village grocer",
  action: "categorise",
  category_ids: ["c-food"],
  month_shift: { months_earlier: 0, next_month_from_day: null },
  schedule: { frequency: "monthly", due_month: null },
  is_recurring: false,
  enabled: true,
  paused: false,
  matched_this_year: 23,
  matched_year: 2026,
  last_match: "2026-09-27",
  created_at: "2026-01-01T00:00:00Z",
  ...o,
});

const preview = (o: Record<string, unknown> = {}) => ({
  pattern: "village grocer",
  matches: 23,
  unsorted_in_month: 0,
  samples: [],
  already_sorted: 0,
  already_sorted_samples: [],
  overlaps: [],
  ...o,
});

/** The rules the list reads, which a test may change (a save, another tab's delete). */
function serve(rules: { current: unknown[] }) {
  server.use(
    http.get("/api/v1/rules", () => HttpResponse.json(rules.current)),
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview())),
  );
}

/** The definition a `<dt>` with this text names, in the dialog. */
const fact = (dialog: HTMLElement, label: string) => {
  const term = within(dialog)
    .getAllByRole("term")
    .find((dt) => dt.textContent === label);
  return term?.nextElementSibling as HTMLElement | undefined;
};

async function rulesTable() {
  const table = await screen.findByRole("table", { name: "Rules" });
  await within(table).findAllByText("🍽️ Food");
  return table;
}

describe("a rule's view", () => {
  test("a click on the rule's cells opens its view; the switch, the matched count and ⋯ don't", async () => {
    serve({ current: [rule()] });
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    const row = within(table).getAllByRole("row")[1]!;
    const cells = within(row).getAllByRole("cell");

    await user.click(within(row).getByRole("switch"));
    // The matched cell is the link's: a near miss beside it does nothing.
    await user.click(cells[6]!);
    await user.click(
      within(row).getByRole("button", {
        name: "More actions for village grocer",
      }),
    );
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Outcome, then Last match: both open it.
    await user.click(cells[3]!);
    const dialog = await screen.findByRole("dialog", {
      name: "village grocer",
    });
    expect(
      within(dialog).getByRole("button", { name: "Edit rule" }),
    ).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await user.click(cells[7]!);
    expect(
      await screen.findByRole("dialog", { name: "village grocer" }),
    ).toBeInTheDocument();
  });

  test("the rule's name is its one button: it says it opens a dialog, and focus comes back to it", async () => {
    serve({ current: [rule({ label: "Groceries" })] });
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    const name = within(table).getByRole("button", { name: "Groceries" });
    expect(name).toHaveAttribute("aria-haspopup", "dialog");
    name.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Groceries" });
    // jsdom's <dialog> fires no cancel on Escape: the browser's event, sent by hand.
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(name).toHaveFocus());
  });

  test("it lists what the rule does: its text, amount, outcome, schedule, month and matches", async () => {
    serve({
      current: [
        rule({
          label: "Flat rent",
          pattern: "bluebird lettings",
          amount: { value: "-700.0000", currency: "EUR" },
          enabled: false,
          is_recurring: true,
          schedule: { frequency: "quarterly", due_month: 2 },
          month_shift: { months_earlier: 2, next_month_from_day: null },
          matched_this_year: 4,
          matched_year: 2026,
          last_match: "2026-08-03",
        }),
      ],
    });
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    await user.click(within(table).getByRole("button", { name: "Flat rent" }));
    const dialog = await screen.findByRole("dialog", { name: "Flat rent" });
    // Under the name: the text it matches, and that it is off.
    expect(within(dialog).getAllByText("bluebird lettings")).toHaveLength(2);
    expect(within(dialog).getByText("Off")).toBeInTheDocument();
    expect(fact(dialog, "Matches")).toHaveTextContent("bluebird lettings");
    expect(fact(dialog, "Amount")).toHaveTextContent(
      formatMoney("-700.0000", "EUR", "en-GB", { signDisplay: "exceptZero" }),
    );
    expect(fact(dialog, "Outcome")).toHaveTextContent("🍽️ Food");
    expect(fact(dialog, "Recurring")).toHaveTextContent(
      "Every 3 months · Feb, May, Aug, Nov",
    );
    expect(fact(dialog, "Counts in")).toHaveTextContent("2 months earlier");
    expect(
      within(fact(dialog, "Matched this year")!).getByRole("link", {
        name: "Show the 4 entries “Flat rent” matched in 2026",
      }),
    ).toBeInTheDocument();
    expect(fact(dialog, "Last match")).toHaveTextContent("3 August 2026");
  });

  test("a plain rule says it takes any amount, and leaves out what it doesn't have", async () => {
    serve({
      current: [rule({ paused: true, matched_this_year: 0, last_match: null })],
    });
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    await user.click(
      within(table).getByRole("button", { name: "village grocer" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "village grocer",
    });
    expect(
      within(dialog).getByText("Paused: category archived"),
    ).toBeInTheDocument();
    // The title is already the text it matches: it isn't repeated under it.
    expect(within(dialog).getAllByText("village grocer")).toHaveLength(2);
    expect(within(dialog).queryByText("Off")).not.toBeInTheDocument();
    expect(fact(dialog, "Amount")).toHaveTextContent("Any amount");
    expect(fact(dialog, "Matched this year")).toHaveTextContent("None in 2026");
    expect(fact(dialog, "Recurring")).toBeUndefined();
    expect(fact(dialog, "Counts in")).toBeUndefined();
    expect(fact(dialog, "Last match")).toBeUndefined();
  });

  test("the matched link in the view closes it and opens the entries it counted", async () => {
    serve({ current: [rule({ matched_this_year: 2, matched_year: 2025 })] });
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page(
            [
              txn({ id: "t1", effective_date: "2025-12-02" }),
              txn({ id: "t2", effective_date: "2025-03-14" }),
            ],
            { total: 2 },
          ),
        ),
      ),
    );
    const { user, router } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    await user.click(
      within(table).getByRole("button", { name: "village grocer" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "village grocer",
    });
    await user.click(
      within(dialog).getByRole("link", {
        name: "Show the 2 entries “village grocer” matched in 2025",
      }),
    );
    expect(
      await screen.findByText("2 entries matched by “village grocer” in 2025"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({
      rule: "r1",
      year: 2025,
    });
  });

  test("a tracker's rule that matched nothing here says where its entries are", async () => {
    server.use(
      http.get("/api/v1/trackers", () =>
        HttpResponse.json([
          tracker({ id: "tr-cabin", name: "Cabin build", account_ids: [] }),
        ]),
      ),
      http.get("/api/v1/categories", () =>
        HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
      ),
    );
    serve({
      current: [
        rule({
          id: "r9",
          pattern: "sawmill",
          category_ids: ["c-timber"],
          matched_this_year: 0,
        }),
      ],
    });
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await screen.findByRole("table", { name: "Rules" });
    await within(table).findByText(/Cabin build ›/);
    await user.click(within(table).getByRole("button", { name: "sawmill" }));
    const dialog = await screen.findByRole("dialog", { name: "sawmill" });
    expect(fact(dialog, "Outcome")).toHaveTextContent(
      "Cabin build › 🪵 Timber",
    );
    const matched = fact(dialog, "Matched this year")!;
    expect(matched).toHaveTextContent("None in 2026");
    expect(
      within(matched).getByRole("link", {
        name: "Its entries aren’t listed in Expenses: see them on Cabin build’s page.",
      }),
    ).toBeInTheDocument();
  });

  test("its pencil edits the rule in place; Save shows the saved rule, with focus on the pencil", async () => {
    const rules = { current: [rule()] as unknown[] };
    let patch: unknown;
    serve(rules);
    server.use(
      http.patch("/api/v1/rules/r1", async ({ request }) => {
        patch = await request.json();
        const saved = rule({ label: "Groceries" });
        rules.current = [saved];
        return HttpResponse.json({
          rule: saved,
          applied: 0,
          adopted: 0,
          applied_ids: [],
          years: [],
        });
      }),
    );
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    await user.click(
      within(table).getByRole("button", { name: "village grocer" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "village grocer",
    });
    await user.click(within(dialog).getByRole("button", { name: "Edit rule" }));
    expect(
      within(dialog).getByRole("heading", { name: "Edit rule" }),
    ).toBeInTheDocument();
    // One dialog: the editor is in the view's place.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      within(dialog).queryByRole("button", { name: "Edit rule" }),
    ).not.toBeInTheDocument();
    await user.type(
      within(dialog).getByLabelText("Name (optional)"),
      "Groceries",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(patch).toMatchObject({ label: "Groceries" }));
    expect(
      await within(dialog).findByRole("heading", { name: "Groceries" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Edit rule" }),
    ).toHaveFocus();
    expect(fact(dialog, "Matches")).toHaveTextContent("village grocer");
    // The list read it again; closing gives focus back to the row's name.
    await within(table).findByRole("button", { name: "Groceries" });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        within(table).getByRole("button", { name: "Groceries" }),
      ).toHaveFocus(),
    );
  });

  test("Escape in the editor goes back to the view; Escape in the view closes it", async () => {
    serve({ current: [rule()] });
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    await user.click(
      within(table).getByRole("button", { name: "village grocer" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "village grocer",
    });
    await user.click(within(dialog).getByRole("button", { name: "Edit rule" }));
    await within(dialog).findByRole("heading", { name: "Edit rule" });
    // jsdom's <dialog> fires no cancel on Escape: the browser's event, sent by hand.
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(
      within(dialog).getByRole("heading", { name: "village grocer" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Edit rule" }),
    ).toHaveFocus();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  test("the editor's second step and its Back work in place, and taking the entries returns to the view", async () => {
    const rules = { current: [rule()] as unknown[] };
    let patch: Record<string, unknown> | undefined;
    serve(rules);
    server.use(
      http.post("/api/v1/rules/preview", () =>
        HttpResponse.json(
          preview({
            moves_month: 2,
            adoptable: [1, 2].map((i) => ({
              id: `a${i}`,
              effective_date: "2026-08-31",
              description: `GROCER RECEIPT ${i}`,
              amount: "-12.0000",
              currency: "EUR",
              classification: "categorised",
              category_id: "c-food",
            })),
            adoptable_total: 2,
            adoptable_ids: ["a1", "a2"],
          }),
        ),
      ),
      http.patch("/api/v1/rules/r1", async ({ request }) => {
        patch = (await request.json()) as Record<string, unknown>;
        const saved = rule({
          month_shift: { months_earlier: 1, next_month_from_day: null },
        });
        rules.current = [saved];
        return HttpResponse.json({
          rule: saved,
          applied: 0,
          adopted: 2,
          applied_ids: ["a1", "a2"],
          years: [{ year: 2026, applied: 0, adopted: 2, listed: 2 }],
        });
      }),
    );
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await rulesTable();
    await user.click(
      within(table).getByRole("button", { name: "village grocer" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "village grocer",
    });
    await user.click(within(dialog).getByRole("button", { name: "Edit rule" }));
    await user.selectOptions(
      await within(dialog).findByLabelText("Counts in"),
      "earlier",
    );
    await within(dialog).findByText(/also match/);
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));
    expect(
      await within(dialog).findByRole("heading", {
        name: "Let the rule take these entries?",
      }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(
      within(dialog).getByRole("heading", { name: "Edit rule" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Save rule" }),
    ).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Let the rule take them",
      }),
    );
    await waitFor(() =>
      expect(patch).toMatchObject({ adopt_ids: ["a1", "a2"] }),
    );
    expect(
      await within(dialog).findByRole("heading", { name: "village grocer" }),
    ).toBeInTheDocument();
    expect(fact(dialog, "Counts in")).toHaveTextContent("1 month earlier");
  });

  test("a rule gone from the list while its view was open gives focus to the search", async () => {
    const rules = { current: [rule(), rule({ id: "r2", pattern: "edp" })] };
    serve(rules);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { user } = renderExpenses("/expenses/rules?month=2026-09", {
      queryClient,
    });
    const table = await rulesTable();
    await user.click(
      within(table).getByRole("button", { name: "village grocer" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "village grocer",
    });
    // Another tab deleted it: the view keeps its last copy.
    rules.current = [rule({ id: "r2", pattern: "edp" })];
    await queryClient.invalidateQueries();
    await waitFor(() =>
      expect(within(table).queryByText("village grocer")).toBeNull(),
    );
    expect(
      within(dialog).getByRole("heading", { name: "village grocer" }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        screen.getByRole("searchbox", { name: "Search rules" }),
      ).toHaveFocus(),
    );
  });
});
