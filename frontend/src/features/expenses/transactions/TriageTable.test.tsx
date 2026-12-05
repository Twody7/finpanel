import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import {
  BILL,
  CATEGORIES,
  counts,
  page,
  summary,
  SYNCED_ACCOUNT,
  txn,
} from "../fixtures";
import { renderExpenses } from "../testing";
import { ONE_ROW, TABLE_COLUMNS } from "./TriageTable";
import { tracker } from "@/features/trackers/fixtures";

// jsdom lays nothing out: the toolbar's measured width is set here, wide by default.
const toolbarWidth = vi.hoisted(() => ({ px: 4000 }));
vi.mock("@/shared/useElementWidth", async (original) => ({
  ...(await original<typeof import("@/shared/useElementWidth")>()),
  useElementWidth: () => [() => {}, toolbarWidth.px] as const,
}));

const rows = [
  txn({ id: "t1", description: "Corner Grocer", amount: "-42.1000" }),
  txn({
    id: "t2",
    description: "Farmácia Silva",
    amount: "-12.4000",
    shortlist: ["c-health", "c-child"],
  }),
  txn({
    id: "t3",
    description: "EDP",
    amount: "-61.0200",
    classification: "categorised",
    category_id: "c-food",
    triage_source: "rule",
    rule: { id: "r1", pattern: "edp" },
  }),
  txn({
    id: "t4",
    description: "Card purchase",
    status: "pending",
    booking_date: null,
  }),
];

afterEach(() => {
  vi.useRealTimers();
  toolbarWidth.px = 4000;
});

beforeEach(() => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page(rows, { total: 4 })),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({
          triage: 2,
          rule: 1,
          all: 4,
          latest_unsorted_month: "2026-09",
        }),
      ),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: 3, sorted: 1, unsorted: 2 })),
    ),
  );
});

test("a rule-set row shows a lightning in the By rule column, described on its picker", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = within(grid).getByRole("combobox", { name: /Category for EDP/ });
  // The chip is just the category; the lightning has its own column.
  expect(box).toHaveTextContent(/^.*Food$/);
  expect(
    within(box).queryByTestId("set-automatically"),
  ).not.toBeInTheDocument();
  expect(within(grid).queryByRole("img")).not.toBeInTheDocument();
  const row = box.closest("tr") as HTMLElement;
  const cells = within(row).getAllByRole("gridcell");
  expect(cells).toHaveLength(8);
  const byRule = cells[6]!;
  expect(within(byRule).getByTestId("set-automatically")).toBeInTheDocument();
  // In the grid it reads after the column's name: "By rule, edp".
  expect(byRule).toHaveTextContent("edp");
  // Keyboard users hear the pattern on the picker itself.
  expect(box).toHaveAccessibleDescription("Set by rule “edp”");
  // A mouse user gets the pattern on hovering the lightning.
  await user.hover(within(byRule).getByTestId("set-automatically"));
  // The tip (aria-hidden: the picker's description already says it) names the rule, nothing more.
  await waitFor(() =>
    expect(
      screen
        .getAllByText("Set by rule “edp”")
        .some((el) => el.getAttribute("aria-hidden") === "true"),
    ).toBe(true),
  );
  expect(screen.queryByText(/edit it from/)).not.toBeInTheDocument();
  // A manual or unsorted row has no badge and an undescribed picker.
  const unsorted = within(grid).getByRole("combobox", {
    name: /Category for Corner Grocer/,
  });
  expect(
    within(unsorted.closest("tr")!).queryByTestId("set-automatically"),
  ).not.toBeInTheDocument();
  expect(unsorted).not.toHaveAttribute("aria-describedby");
});

const matchedTransfer = txn({
  id: "t9",
  description: "Transfer from Current",
  amount: "250.0000",
  account_name: "Savings",
  classification: "transfer",
  triage_source: "transfer_match",
  transfer_peer: {
    id: "t10",
    account_name: "Current",
    amount: "-250.0000",
    currency: "EUR",
    effective_date: "2026-10-03",
  },
});

test("a matched transfer shows an Auto badge, reads as matched automatically, with a neutral amount", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page(
          [
            matchedTransfer,
            txn({ id: "t11", description: "Refund", amount: "12.0000" }),
          ],
          { total: 2 },
        ),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = within(grid).getByRole("combobox", {
    name: /Transfer from Current/,
  });
  expect(
    within(box.closest("tr")!).getByTestId("set-automatically"),
  ).toBeInTheDocument();
  expect(box).toHaveAccessibleDescription("Matched automatically");
  const row = box.closest("tr") as HTMLElement;
  // Money moving between the household's own accounts is neither in nor out.
  const amount = within(row).getByText("+€250.00");
  expect(amount).not.toHaveClass("text-success");
  // Money that came in and is not yet categorised still reads as income.
  const refund = within(grid)
    .getByRole("combobox", { name: /Category for Refund/ })
    .closest("tr") as HTMLElement;
  expect(within(refund).getByText("+€12.00")).toHaveClass("text-success");
});

test("pending money in recedes: never green", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t12",
            description: "Market takings",
            amount: "40.0000",
            status: "pending",
          }),
          txn({ id: "t13", description: "Refund", amount: "12.0000" }),
        ]),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  expect(await within(grid).findByText("+€40.00")).not.toHaveClass(
    "text-success",
  );
  expect(within(grid).getByText("+€12.00")).toHaveClass("text-success");
});

test("presets show counts and the rows render with their outcome", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  expect(
    screen.getByRole("button", { name: "To categorise, 2" }),
  ).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("button", { name: "All, 4" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    within(grid).getByRole("combobox", { name: /Category for EDP/ }),
  ).toHaveTextContent("Food");
  expect(within(grid).getByText("Bank still processing")).toBeInTheDocument();
  // The footer sits outside the grid so its buttons are not grid tab stops.
  expect(within(grid).queryByText("1–4 of 4")).not.toBeInTheDocument();
  expect(screen.getByText("1–4 of 4")).toBeInTheDocument();
});

test("typing filters the picker and Enter assigns, keeps the row and moves on", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t1/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        previous: [
          {
            id: "t1",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      });
    }),
  );
  let gets = 0;
  server.use(
    http.get("/api/v1/transactions", () => {
      gets += 1;
      // Any refetch would see the sorted row drop out of the To sort list.
      return HttpResponse.json(
        page(gets === 1 ? rows : rows.slice(1), { total: 4 }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  const first = await screen.findByRole("combobox", {
    name: /Category for Corner Grocer/,
  });
  first.focus();
  await user.keyboard("{Enter}fo{Enter}");
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-food" },
    }),
  );
  // Returning to the tab must not refetch the list and drop the sorted row.
  await new Promise((r) => setTimeout(r, 20));
  focusManager.setFocused(false);
  focusManager.setFocused(undefined);
  await new Promise((r) => setTimeout(r, 80));
  expect(gets).toBe(1);
  expect(screen.getByText("Corner Grocer")).toBeInTheDocument(); // stays in place
  expect(
    screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
  ).toHaveFocus();
});

test("switching preset writes the view to the URL", async () => {
  const { router, user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "By rule, 1" }));
  expect(router.state.location.search).toMatchObject({
    view: "rule",
    month: "2026-09",
  });
});

test("next page uses the cursor", async () => {
  const seen: (string | null)[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      seen.push(cursor);
      return HttpResponse.json(
        cursor
          ? page([txn({ id: "t9" })], {
              total: 101,
              start_index: 100,
              prev_cursor: "p",
            })
          : page(rows, { total: 101, next_cursor: "n" }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "Next" }));
  expect(await screen.findByText("101–101 of 101")).toBeInTheDocument();
  expect(seen).toContain("n");
});

const emptyUndo = { previous: [], rule: null, applied: 0 };

test("a new page starts on its first row, with the selection cleared", async () => {
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      return HttpResponse.json(
        cursor
          ? page([txn({ id: "t9", description: "Next page row" })], {
              total: 3,
              start_index: 2,
              prev_cursor: "p",
            })
          : page(rows.slice(0, 2), { total: 3, next_cursor: "n" }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  (
    await screen.findByRole("combobox", { name: /Category for Farmácia Silva/ })
  ).focus();
  await user.keyboard("{ArrowDown}");
  expect(
    await screen.findByRole("combobox", { name: /Category for Next page row/ }),
  ).toHaveFocus();
});

test("Enter on the Next button pages instead of opening a picker", async () => {
  const seen: (string | null)[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      seen.push(cursor);
      return HttpResponse.json(
        page(rows, { total: 101, next_cursor: cursor ? null : "n" }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const next = await screen.findByRole("button", { name: "Next" });
  next.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(seen).toContain("n"));
});

test("bulk selection sorts the selected booked rows and skips pending ones", async () => {
  let body: unknown;
  server.use(
    http.post("/api/v1/transactions/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(emptyUndo);
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(
    await screen.findByRole("checkbox", { name: "Select Corner Grocer" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select Farmácia Silva" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select Card purchase" }),
  );
  screen.getByRole("combobox", { name: /Category for Corner Grocer/ }).focus();
  await user.keyboard("{Enter}fo{Enter}");
  await waitFor(() =>
    expect(body).toEqual({
      ids: ["t1", "t2"],
      outcome: { kind: "category", category_id: "c-food" },
    }),
  );
});

test("a selection with no booked rows on this page falls back to the active row", async () => {
  let single: unknown;
  let bulk = false;
  server.use(
    http.put("/api/v1/transactions/t1/triage", async ({ request }) => {
      single = await request.json();
      return HttpResponse.json(emptyUndo);
    }),
    http.post("/api/v1/transactions/triage", () => {
      bulk = true;
      return HttpResponse.json(emptyUndo);
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(
    await screen.findByRole("checkbox", { name: "Select Card purchase" }),
  );
  screen.getByRole("combobox", { name: /Category for Corner Grocer/ }).focus();
  await user.keyboard("{Enter}fo{Enter}");
  await waitFor(() => expect(single).toBeTruthy());
  expect(bulk).toBe(false);
});

test("Delete clears the active row's sorting", async () => {
  let hit = false;
  server.use(
    http.delete("/api/v1/transactions/t3/triage", () => {
      hit = true;
      return HttpResponse.json(emptyUndo);
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  (await screen.findByRole("combobox", { name: /Category for EDP/ })).focus();
  await user.keyboard("{Delete}");
  await waitFor(() => expect(hit).toBe(true));
});

test("the account filter only appears with more than one account", async () => {
  const first = renderExpenses("/expenses?month=2026-09&view=all", {
    accounts: [{ ...SYNCED_ACCOUNT, id: "a1", display_name: "Acc a1" }],
  });
  await screen.findByRole("grid", { name: "Transactions" });
  expect(screen.queryByLabelText("Account")).not.toBeInTheDocument();
  void first;
});

test("with two accounts the account filter is offered", async () => {
  renderExpenses("/expenses?month=2026-09&view=all", {
    accounts: [
      { ...SYNCED_ACCOUNT, id: "a1" },
      { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
    ],
  });
  expect(await screen.findByLabelText("Account")).toBeInTheDocument();
});

test("changing a filter returns to the first page", async () => {
  const seen: { cursor: string | null; category: string | null }[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const u = new URL(request.url).searchParams;
      seen.push({ cursor: u.get("cursor"), category: u.get("category_id") });
      return HttpResponse.json(
        page(rows, {
          total: 101,
          next_cursor: "n",
          prev_cursor: u.get("cursor") ? "p" : null,
        }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "Next" }));
  await waitFor(() => expect(seen.some((s) => s.cursor === "n")).toBe(true));
  await user.selectOptions(screen.getByLabelText("Category"), "c-food");
  await waitFor(() =>
    expect(seen.at(-1)).toEqual({ cursor: null, category: "c-food" }),
  );
});

test("a failed assignment shows the error and does not throw", async () => {
  const unhandled = vi.fn();
  window.addEventListener("unhandledrejection", unhandled);
  server.use(
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "conflict",
          status: 409,
          detail: "That entry changed; refresh and try again.",
        },
        { status: 409 },
      ),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("{Enter}fo{Enter}");
  expect(
    await screen.findByText("That entry changed; refresh and try again."),
  ).toBeInTheDocument();
  window.removeEventListener("unhandledrejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

test("Shift+Enter assigns, then opens the Remember dialog prefilled from the row", async () => {
  server.use(
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({
        previous: [
          {
            id: "t1",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("{Enter}fo{Shift>}{Enter}{/Shift}");
  expect(
    await screen.findByLabelText("Matches when the description contains"),
  ).toHaveValue("corner grocer");
  expect(screen.getByRole("button", { name: "Save rule" })).toBeInTheDocument();
});

describe("opening the Remember dialog", () => {
  const rule = {
    id: "r1",
    pattern: "edp",
    action: "categorise",
    category_ids: ["c-food"],
    month_shift: { months_earlier: 0, next_month_from_day: null },
    schedule: { frequency: "monthly", due_month: null },
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 3,
    matched_year: 2026,
    last_match: "2026-09-01",
    created_at: "2026-01-01T00:00:00Z",
  };
  beforeEach(() => {
    server.use(http.get("/api/v1/rules", () => HttpResponse.json([rule])));
  });

  const manual = txn({
    id: "t6",
    description: "Lidl",
    classification: "categorised",
    category_id: "c-food",
    triage_source: "manual",
  });

  test("Create rule on a hand-categorised row's menu prefills from its outcome", async () => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([...rows, manual], { total: 5 })),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /More actions for Lidl/ }),
    );
    await user.click(
      await screen.findByRole("menuitem", {
        name: "Create rule",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "New rule",
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getByLabelText("Category"),
    ).toHaveValue("c:c-food");
  });

  test("No category then Undo brings the rule back whole: its lightning and its pattern", async () => {
    const snapshot = {
      id: "t3",
      classification: "categorised",
      category_id: "c-food",
      triage_source: "rule",
      rule_id: "r1",
      transfer_peer_id: null,
    };
    server.use(
      http.delete("/api/v1/transactions/t3/triage", () =>
        HttpResponse.json({ previous: [snapshot], rule: null, applied: 0 }),
      ),
      http.post(
        "/api/v1/transactions/triage/restore",
        () => new HttpResponse(null, { status: 204 }),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    const row = box.closest("tr")!;
    await user.click(box);
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: "No category",
      }),
    );
    await waitFor(() =>
      expect(
        within(row).queryByTestId("set-automatically"),
      ).not.toBeInTheDocument(),
    );
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    const byRule = within(row).getAllByRole("gridcell")[6]!;
    await waitFor(() =>
      expect(
        within(byRule).getByTestId("set-automatically"),
      ).toBeInTheDocument(),
    );
    expect(byRule).toHaveTextContent("edp");
    expect(
      screen.getByRole("combobox", { name: /Category for EDP/ }),
    ).toHaveAccessibleDescription("Set by rule “edp”");
  });

  test("Edit rule on a rule-sorted row opens that rule", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /More actions for EDP/ }),
    );
    const edit = await screen.findByRole("menuitem", {
      name: "Edit rule “edp”",
    });
    // A rule already decides this row: a second one would only compete with it.
    expect(
      screen.queryByRole("menuitem", { name: /Create rule/ }),
    ).not.toBeInTheDocument();
    await user.click(edit);
    expect(
      await screen.findByRole("dialog", { name: "Edit rule" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Matches when the description contains"),
    ).toHaveValue("edp");
  });

  test("a matched transfer's menu offers no rule", async () => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([matchedTransfer], { total: 1 })),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", {
        name: /More actions for Transfer from Current/,
      }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Unpair" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /rule/i }),
    ).not.toBeInTheDocument();
  });

  const reassigned = (id: string) => ({
    previous: [
      {
        id,
        classification: "categorised",
        category_id: "c-food",
        triage_source: "rule",
        rule_id: "r1",
        suggested_rule_id: null,
        transfer_peer_id: null,
      },
    ],
    rule: null,
    applied: 0,
  });

  test("re-assigning a rule-set row offers Edit rule, opening the rule with the new category", async () => {
    server.use(
      http.put("/api/v1/transactions/t3/triage", () =>
        HttpResponse.json(reassigned("t3")),
      ),
      http.post("/api/v1/rules/preview", () =>
        HttpResponse.json({
          pattern: "edp",
          matches: 3,
          unsorted_in_month: 0,
          samples: [],
          already_sorted: 0,
          already_sorted_samples: [],
          overlaps: [],
        }),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    (await screen.findByRole("combobox", { name: /Category for EDP/ })).focus();
    await user.keyboard("{Enter}rent{Enter}");
    expect(await screen.findByText("Rent assigned")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Create rule/ }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit rule" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit rule" });
    expect(
      within(dialog).getByLabelText("Matches when the description contains"),
    ).toHaveValue("edp");
    // The rule, offered with the category just chosen in place of its own.
    expect(within(dialog).getByLabelText("Category")).toHaveValue("c:c-rent");
  });

  test("Shift+Enter on a rule-set row assigns, then opens that rule to edit", async () => {
    server.use(
      http.put("/api/v1/transactions/t3/triage", () =>
        HttpResponse.json(reassigned("t3")),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    (await screen.findByRole("combobox", { name: /Category for EDP/ })).focus();
    await user.keyboard("{Enter}");
    // The popover's key strip says what ⇧↵ does here.
    expect(
      screen.getByText("↑↓ choose · ↵ assign · ⇧↵ edit rule · Esc close"),
    ).toBeInTheDocument();
    await user.keyboard("rent{Shift>}{Enter}{/Shift}");
    const dialog = await screen.findByRole("dialog", { name: "Edit rule" });
    expect(within(dialog).getByLabelText("Category")).toHaveValue("c:c-rent");
  });

  test("re-assigning a matched transfer offers no rule action", async () => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([matchedTransfer], { total: 1 })),
      ),
      http.put("/api/v1/transactions/t9/triage", () =>
        HttpResponse.json({ previous: [], rule: null, applied: 0 }),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    (
      await screen.findByRole("combobox", { name: /Transfer from Current/ })
    ).focus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByText("↑↓ choose · ↵ assign · Esc close"),
    ).toBeInTheDocument();
    await user.keyboard("exc{Enter}");
    expect(await screen.findByText("Exclude assigned")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /(Create|Edit) rule/ }),
    ).not.toBeInTheDocument();
  });

  test("the assignment toast's Remember action opens the dialog", async () => {
    server.use(
      http.put("/api/v1/transactions/t1/triage", () =>
        HttpResponse.json({
          previous: [
            {
              id: "t1",
              classification: null,
              category_id: null,
              triage_source: null,
              rule_id: null,
              suggested_rule_id: null,
              transfer_peer_id: null,
            },
          ],
          rule: null,
          applied: 0,
        }),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    (
      await screen.findByRole("combobox", {
        name: /Category for Corner Grocer/,
      })
    ).focus();
    await user.keyboard("{Enter}fo{Enter}");
    await user.click(
      await screen.findByRole("button", { name: "Create rule" }),
    );
    expect(
      await screen.findByLabelText("Matches when the description contains"),
    ).toHaveValue("corner grocer");
  });
});

test("rows a new rule sorts stay in place, shown sorted by it, without refetching the list", async () => {
  const twin = txn({
    id: "t5",
    description: "Corner Grocer Braga",
    counterparty_name: "Corner Grocer Braga",
  });
  let gets = 0;
  let countsGets = 0;
  let summaryGets = 0;
  server.use(
    http.get("/api/v1/transactions/counts", () => {
      countsGets += 1;
      return HttpResponse.json(
        counts({
          triage: 2,
          rule: 1,
          all: 4,
          latest_unsorted_month: "2026-09",
        }),
      );
    }),
    http.get("/api/v1/expenses/summary", () => {
      summaryGets += 1;
      return HttpResponse.json(summary({ booked: 3, sorted: 1, unsorted: 2 }));
    }),
    http.get("/api/v1/transactions", () => {
      gets += 1;
      // A refetch would drop every sorted row out of the To sort list.
      return HttpResponse.json(
        page(gets === 1 ? [...rows, twin] : [rows[1]!], { total: 5 }),
      );
    }),
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({ previous: [], rule: null, applied: 0 }),
    ),
    http.post("/api/v1/rules/preview", () =>
      HttpResponse.json({
        pattern: "corner grocer",
        matches: 2,
        unsorted_in_month: 1,
        samples: [],
        already_sorted: 0,
        already_sorted_samples: [],
        overlaps: [],
      }),
    ),
    http.post("/api/v1/rules", () =>
      HttpResponse.json(
        {
          rule: {
            id: "r7",
            pattern: "corner grocer",
            action: "categorise",
            category_ids: ["c-food"],
            month_shift: { months_earlier: 0, next_month_from_day: null },
            schedule: { frequency: "monthly", due_month: null },
            is_recurring: false,
            enabled: true,
            paused: false,
            matched_this_year: 2,
            matched_year: 2026,
            last_match: "2026-09-27",
            created_at: "2026-09-30T00:00:00Z",
          },
          applied: 1,
          applied_ids: ["t5"],
          years: [{ year: 2026, applied: 1, adopted: 0, listed: 1 }],
        },
        { status: 201 },
      ),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer,/ })
  ).focus();
  await user.keyboard("{Enter}fo{Shift>}{Enter}{/Shift}");
  const save = await screen.findByRole("button", { name: "Save rule" });
  const countsBefore = countsGets;
  const summaryBefore = summaryGets;
  await user.click(save);
  await screen.findByText(/Rule saved · applied to 1 other entry/);
  await waitFor(() => {
    expect(countsGets).toBeGreaterThan(countsBefore);
    expect(summaryGets).toBeGreaterThan(summaryBefore);
  });
  await new Promise((r) => setTimeout(r, 80));
  expect(gets).toBe(1);
  const grid = screen.getByRole("grid", { name: "Transactions" });
  const twinRow = within(grid)
    .getByRole("combobox", { name: /Category for Corner Grocer Braga/ })
    .closest("tr")!;
  expect(within(twinRow).getByText(/Food/)).toBeInTheDocument();
  expect(
    within(twinRow).getByRole("combobox", { name: /Corner Grocer Braga/ }),
  ).toHaveAccessibleDescription("Set by rule “corner grocer”");
  expect(
    within(grid).getByRole("combobox", { name: /Category for Corner Grocer,/ }),
  ).toBeInTheDocument();
});

describe("a still table", () => {
  test("fixed layout with set column widths, and the actions column on every row", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    expect(grid).toHaveClass("table-fixed", "w-full");
    const widths = within(grid)
      .getAllByRole("columnheader")
      .map((th) => th.className.match(/\bw-\S+/)?.[0] ?? null);
    // The By rule column sits between Category and the row menu; the web search has its
    // own narrow column between Date and Description.
    expect(widths).toEqual([
      "w-10",
      "w-28",
      "w-9",
      null,
      "w-44",
      "w-64",
      "w-20",
      "w-11",
    ]);
    // A pending row has no actions yet; its ⋯ keeps the column's place, unseen.
    const pending = within(grid).getByText("Card purchase").closest("tr")!;
    const spacer = pending.querySelectorAll("td")[7]!.firstElementChild;
    expect(spacer).toHaveClass("invisible");
    expect(spacer).toHaveAttribute("aria-hidden", "true");
    expect(
      screen.queryByRole("button", { name: /More actions for Card purchase/ }),
    ).not.toBeInTheDocument();
    // A booked row can always be counted in another month.
    expect(
      screen.getByRole("button", { name: /More actions for Corner Grocer/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /More actions for EDP/ }),
    ).toBeInTheDocument();
  });

  test("rows are one 48px line: every cell centred, the picker alone in its cell", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    const row = box.closest("tr")!;
    expect(row).toHaveClass("h-12");
    for (const cell of within(row).getAllByRole("gridcell"))
      expect(cell).toHaveClass("align-middle");
    const cell = box.closest("td")!;
    // The picker is alone in its cell; its lightning sits in the next one.
    expect(cell.children).toHaveLength(1);
    expect(cell.firstElementChild).toBe(box.closest("div"));
    expect(
      within(cell.nextElementSibling as HTMLElement).getByTestId(
        "set-automatically",
      ),
    ).toBeInTheDocument();
    expect(box).toHaveClass("h-8");
    // No tick and no second line in the date cell: one line, its full text on hover.
    const date = within(row).getAllByRole("gridcell")[1]!;
    expect(date).toHaveTextContent(/^27 Sept$/);
    expect(date).toHaveAttribute("title", "27 Sept");
    // The cleaned description alone: the bank's raw text is left to the hover title.
    const description = within(row).getAllByRole("gridcell")[3]!;
    const line = description.firstElementChild!;
    expect(line).toHaveClass(
      "flex",
      "min-w-0",
      "items-center",
      "max-w-[48rem]",
    );
    expect(line).toHaveTextContent(/^EDP$/);
    expect(line.children).toHaveLength(1);
    expect(line).toHaveAttribute("title", "EDP · COMPRA 4421 CORNER GROCER");
  });

  test("the meta keeps only short facts: Added by hand, and the account when several are shown", async () => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page([
            txn({
              id: "t1",
              description: "Corner Bakery",
              remittance_information: "CARD 0042 CORNER BAKERY LISBOA",
            }),
            txn({
              id: "t2",
              description: "Market Stall",
              account_name: "Revolut",
              source: "manual",
              remittance_information: null,
            }),
            // The raw text says nothing the description doesn't: not repeated on hover.
            txn({
              id: "t3",
              description: "Bookshop",
              remittance_information: "  BOOKSHOP ",
            }),
          ]),
        ),
      ),
    );
    renderExpenses("/expenses?month=2026-09&view=all", {
      accounts: [
        { ...SYNCED_ACCOUNT, id: "a1" },
        { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
      ],
    });
    const line = async (name: RegExp) =>
      within(
        (await screen.findByRole("combobox", { name })).closest("tr")!,
      ).getAllByRole("gridcell")[3]!.firstElementChild!;

    const bakery = await line(/Category for Corner Bakery/);
    expect(bakery).toHaveTextContent(/^Corner BakeryCGD$/);
    expect(bakery).not.toHaveTextContent(/CARD 0042/);
    expect(bakery).toHaveAttribute(
      "title",
      "Corner Bakery · CARD 0042 CORNER BAKERY LISBOA · CGD",
    );

    const stall = await line(/Category for Market Stall/);
    expect(stall).toHaveTextContent(/^Market StallAdded by hand · Revolut$/);
    expect(stall).toHaveAttribute(
      "title",
      "Market Stall · Added by hand · Revolut",
    );

    const shop = await line(/Category for Bookshop/);
    expect(shop).toHaveAttribute("title", "Bookshop · CGD");
  });

  test("a sorted row's trigger is the chip itself; an unsorted one is a field", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const sorted = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    expect(sorted).toHaveClass(
      "inline-flex",
      "max-w-full",
      "bg-surface-subtle",
    );
    expect(sorted).not.toHaveClass("w-full");
    expect(sorted).toHaveTextContent("Food");
    expect(sorted).not.toHaveTextContent("✓");
    expect(sorted.querySelector("svg.lucide-chevron-down")).toBeInTheDocument();
    const unsorted = screen.getByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    expect(unsorted).toHaveClass("w-full", "border-input", "bg-surface");
    expect(unsorted).toHaveTextContent("Choose…");
  });

  // A categorised row beside one still to do, so Hide categorised shows.
  const oneSorted = () =>
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page([
            txn({ id: "t1", description: "Corner Grocer" }),
            txn({
              id: "t2",
              description: "EDP",
              classification: "excluded",
              triage_source: "manual",
            }),
          ]),
        ),
      ),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 1, all: 2 })),
      ),
    );
  const twoAccounts = [
    { ...SYNCED_ACCOUNT, id: "a1" },
    { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
  ];
  // The toolbar's controls in DOM order, which is their tab order.
  async function tabOrder(toolbar: HTMLElement) {
    await within(toolbar).findByRole("button", { name: "Add transaction" });
    await within(toolbar).findByRole("button", { name: /Hide categorised/ });
    const named = (el: Element) =>
      el.getAttribute("role") === "group"
        ? "views"
        : el.matches("[type=search]")
          ? "search"
          : el.tagName === "SELECT"
            ? (el.getAttribute("aria-label") ??
              document.querySelector(`label[for="${el.id}"]`)?.textContent ??
              el.id)
            : el.textContent!.replace(/\s*\(\d+\)$/, "");
    return Array.from(
      toolbar.querySelectorAll(
        "[role=group], button:not([role=group] *), input, select",
      ),
    ).map(named);
  }

  test("one toolbar row on the table's columns: views, Hide categorised, search and account, then the category filter and Add transaction", async () => {
    oneSorted();
    renderExpenses("/expenses?month=2026-09&view=triage", {
      accounts: twoAccounts,
    });
    const toolbar = await screen.findByTestId("table-toolbar");
    // The card's own width picks the layout: the toolbar's wrapper is the container.
    expect(toolbar.parentElement).toHaveClass("[container-type:inline-size]");
    expect(toolbar).toHaveClass("grid", TABLE_COLUMNS, "items-center", "py-3");
    // No padding of its own: the grid spans exactly the table's width.
    expect(toolbar.className).not.toMatch(/\bp[xlr]-/);
    expect(screen.queryByTestId("table-filters")).not.toBeInTheDocument();

    const views = within(toolbar).getByRole("group", { name: "Show" });
    const search = within(toolbar).getByRole("searchbox", { name: "Search" });
    const account = within(toolbar).getByRole("combobox", { name: "Account" });
    const hide = await within(toolbar).findByRole("button", {
      name: "Hide categorised (1)",
    });
    const category = within(toolbar).getByRole("combobox", {
      name: "Category",
    });
    const add = await within(toolbar).findByRole("button", {
      name: "Add transaction",
    });
    // Tab order is reading order: Hide sits right after the views, Add ends the row.
    expect(hide.previousElementSibling).toBe(views);
    expect(await tabOrder(toolbar)).toEqual([
      "views",
      "Hide categorised",
      "search",
      "Account",
      "Category",
      "Add transaction",
    ]);

    // Select, date, web search and Description; Amount, empty; Category, By rule and actions.
    const cells = Array.from(toolbar.children) as HTMLElement[];
    expect(cells).toHaveLength(3);
    const [left, amount, right] = cells as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(left).toHaveClass(
      "col-span-4",
      "items-center",
      "gap-3",
      "pl-4",
      "pr-3",
      "min-w-0",
      "[@container(min-width:95rem)]:flex",
    );
    expect(amount).toBeEmptyDOMElement();
    expect(amount).toHaveClass("[@container(min-width:95rem)]:block");
    expect(right).toHaveClass(
      "col-span-3",
      "items-center",
      "gap-2",
      "pl-2",
      "pr-3",
      "min-w-0",
      "[@container(min-width:95rem)]:flex",
    );
    expect(left).toContainElement(views);
    expect(left).toContainElement(hide);
    expect(right).toContainElement(category);
    expect(right).toContainElement(add);

    // The search is capped, never stretched across a wide column, and never narrower
    // than its placeholder.
    const searchBox = search.closest("div.relative")!;
    expect(searchBox).toHaveClass(
      "flex-1",
      "max-w-[22rem]",
      "[@container(min-width:95rem)]:min-w-[11.5rem]",
    );
    expect(account.closest("div.shrink-0")).toHaveClass(
      "max-w-[22rem]",
      "[@container(min-width:74.5rem)]:w-44",
    );
    expect(hide).toHaveClass("shrink-0", "border-border-strong", "min-h-10");
    expect(hide).not.toHaveClass("order-last");
    expect(hide.className).not.toMatch(/ml-auto/);
    expect(hide).not.toHaveClass("min-h-11");
    // The category filter fills its cell, from the Category column's left edge.
    expect(category.closest("div.flex-1")).toHaveClass(
      "min-w-0",
      "[@container(min-width:95rem)]:px-0",
    );
    expect(add).toHaveClass("shrink-0", "border-border-strong", "min-h-10");
    expect(add).not.toHaveClass("ml-auto");
    // The placeholder and the first options say what they are; the labels are for
    // assistive tech only.
    expect(search).toHaveAttribute("placeholder", "Search descriptions");
    expect(account).toHaveDisplayValue("All accounts");
    expect(category).toHaveDisplayValue("All categories");
    expect(document.querySelector("label")).toBeNull();
    // With two accounts the row needs more room: no class of the one-account threshold.
    expect(toolbar.outerHTML).not.toContain("83rem");
  });

  test("with one account there is no account filter, and one row comes sooner", async () => {
    oneSorted();
    renderExpenses("/expenses?month=2026-09&view=triage");
    const toolbar = await screen.findByTestId("table-toolbar");
    await within(toolbar).findByRole("button", {
      name: "Hide categorised (1)",
    });
    expect(
      within(toolbar).queryByRole("combobox", { name: "Account" }),
    ).not.toBeInTheDocument();
    const [left, , right] = Array.from(toolbar.children);
    expect(left).toHaveClass("[@container(min-width:83rem)]:flex");
    expect(right).toHaveClass("[@container(min-width:83rem)]:flex");
    expect(
      within(toolbar).getByRole("searchbox").closest("div.relative"),
    ).toHaveClass(
      "max-w-[22rem]",
      "[@container(min-width:83rem)]:min-w-[11.5rem]",
    );
    expect(toolbar.outerHTML).not.toContain("95rem");
  });

  test("below the threshold it falls back to two rows: views, Hide categorised and Add, then the filters over their columns", async () => {
    toolbarWidth.px = 1000;
    oneSorted();
    renderExpenses("/expenses?month=2026-09&view=triage", {
      accounts: twoAccounts,
    });
    const toolbar = await screen.findByTestId("table-toolbar");
    const hide = await within(toolbar).findByRole("button", {
      name: "Hide categorised (1)",
    });
    const views = within(toolbar).getByRole("group", { name: "Show" });
    const add = await within(toolbar).findByRole("button", {
      name: "Add transaction",
    });
    // Tab order is reading order: row 1, then row 2.
    expect(await tabOrder(toolbar)).toEqual([
      "views",
      "Hide categorised",
      "Add transaction",
      "search",
      "Account",
      "Category",
    ]);
    const [left, amount, right] = Array.from(toolbar.children);
    // The cells give their controls to the toolbar's own grid...
    expect(left).toHaveClass("contents");
    expect(right).toHaveClass("contents");
    expect(amount).toHaveClass("hidden");
    // ...row 1, the whole width: the views, Hide categorised beside them, Add at the end...
    const first = views.parentElement!;
    expect(hide.previousElementSibling).toBe(views);
    expect(add.parentElement).toBe(first);
    expect(first).toHaveClass(
      "col-span-full",
      "row-start-1",
      "flex",
      "flex-wrap",
      "px-4",
      "[@container(min-width:95rem)]:contents",
    );
    expect(add).toHaveClass("ml-auto");
    expect(hide.className).not.toMatch(/ml-auto/);
    // ...row 2: search and account over Description (stacked while that column is
    // narrow, at the search's width), the category filter over Category.
    const search = within(toolbar).getByRole("searchbox", { name: "Search" });
    const description = search.closest("div.relative")!.parentElement!;
    expect(description).toHaveClass(
      "col-start-4",
      "row-start-2",
      "flex-col",
      "px-3",
      "[@container(min-width:74.5rem)]:flex-row",
      "[@container(min-width:95rem)]:contents",
    );
    const account = within(toolbar).getByRole("combobox", { name: "Account" });
    expect(description).toContainElement(account);
    expect(account.closest("div.shrink-0")).toHaveClass(
      "w-full",
      "max-w-[22rem]",
    );
    expect(search.closest("div.relative")).toHaveClass(
      "min-w-0",
      "max-w-[22rem]",
    );
    const category = within(toolbar).getByRole("combobox", {
      name: "Category",
    });
    expect(category.closest("div.flex-1")).toHaveClass(
      "col-start-6",
      "row-start-2",
      "self-start",
      "px-2",
    );
  });

  test("Add's place in the DOM switches at the same width as the classes", async () => {
    // 95rem with two accounts; jsdom's rem is 16px.
    toolbarWidth.px = 95 * 16 - 1;
    oneSorted();
    renderExpenses("/expenses?month=2026-09&view=triage", {
      accounts: twoAccounts,
    });
    let toolbar = await screen.findByTestId("table-toolbar");
    let add = await within(toolbar).findByRole("button", {
      name: "Add transaction",
    });
    expect(toolbar.children[0]).toContainElement(add);
    cleanup();

    toolbarWidth.px = 95 * 16;
    renderExpenses("/expenses?month=2026-09&view=triage", {
      accounts: twoAccounts,
    });
    toolbar = await screen.findByTestId("table-toolbar");
    add = await within(toolbar).findByRole("button", {
      name: "Add transaction",
    });
    expect(toolbar.children[2]).toContainElement(add);
    expect(toolbar.children[2]).toHaveClass(
      "[@container(min-width:95rem)]:flex",
    );
  });

  test("every one-row class carries the threshold it is filed under", () => {
    for (const [rem, classes] of Object.entries(ONE_ROW))
      for (const cls of Object.values(classes))
        expect(cls).toMatch(
          new RegExp(`^\\[@container\\(min-width:${rem}rem\\)\\]:`),
        );
  });

  test("the toolbar's grid is built from the table's own column widths", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    // Tailwind's w-N is N quarter-rems; the one column without a width takes the rest.
    const template = within(grid)
      .getAllByRole("columnheader")
      .map((th) => {
        const n = th.className.match(/(?:^|\s)w-(\d+(?:\.\d+)?)(?:\s|$)/)?.[1];
        return n ? `${Number(n) / 4}rem` : "minmax(0,1fr)";
      });
    expect(TABLE_COLUMNS).toBe(`grid-cols-[${template.join("_")}]`);
  });
});

describe("sorting the last row on the default landing", () => {
  const undoOf = (id: string) => ({
    previous: [
      {
        id,
        classification: null,
        category_id: null,
        triage_source: null,
        rule_id: null,
        suggested_rule_id: null,
        transfer_peer_id: null,
      },
    ],
    rule: null,
    applied: 0,
  });
  function lastRow() {
    let sorted = false;
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([rows[0]!], { total: 1 })),
      ),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(
          counts({
            triage: sorted ? 0 : 1,
            all: 1,
            latest_unsorted_month: "2026-09",
          }),
        ),
      ),
      http.put("/api/v1/transactions/t1/triage", () => {
        sorted = true;
        return HttpResponse.json(undoOf("t1"));
      }),
      http.post("/api/v1/transactions/triage/restore", () => {
        sorted = false;
        return HttpResponse.json({});
      }),
    );
  }

  test("the view is written to the URL once, and the sorted card shows", async () => {
    lastRow();
    const { router, user } = renderExpenses("/expenses?month=2026-09");
    const first = await screen.findByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ view: "triage" }),
    );
    first.focus();
    await user.keyboard("{Enter}fo{Enter}");
    expect(
      await screen.findByText(/September is fully categorised/),
    ).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ view: "triage" });
  });

  test("the filters leave with the table; the views and Add transaction stay", async () => {
    server.use(
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 0, all: 3 })),
      ),
    );
    renderExpenses("/expenses?month=2026-09&view=triage", {
      accounts: [
        { ...SYNCED_ACCOUNT, id: "a1" },
        { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
      ],
    });
    expect(
      await screen.findByText(/September is fully categorised/),
    ).toBeInTheDocument();
    const toolbar = screen.getByTestId("table-toolbar");
    expect(
      within(toolbar).getByRole("group", { name: "Show" }),
    ).toBeInTheDocument();
    const add = await within(toolbar).findByRole("button", {
      name: "Add transaction",
    });
    // Alone in its cell, it keeps the right end.
    expect(add.parentElement).toHaveClass("justify-end");
    expect(within(toolbar).queryByRole("searchbox")).not.toBeInTheDocument();
    expect(within(toolbar).queryByRole("combobox")).not.toBeInTheDocument();
    expect(
      within(toolbar).queryByRole("button", { name: /Hide categorised/ }),
    ).not.toBeInTheDocument();
  });

  test("Cmd+Z still undoes after the sorted card replaced the table", async () => {
    lastRow();
    const { user } = renderExpenses("/expenses?month=2026-09");
    (
      await screen.findByRole("combobox", {
        name: /Category for Corner Grocer/,
      })
    ).focus();
    await user.keyboard("{Enter}fo{Enter}");
    await screen.findByText(/September is fully categorised/);
    await user.keyboard("{Meta>}z{/Meta}");
    expect(
      await screen.findByRole("combobox", {
        name: /Category for Corner Grocer/,
      }),
    ).toBeInTheDocument();
  });

  test("after the undo from the sorted card the restored row has focus, and Cmd+Z keeps going", async () => {
    const done = new Set<string>();
    const restored: { previous: { id: string }[] }[] = [];
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([rows[0]!, rows[1]!], { total: 2 })),
      ),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(
          counts({
            triage: 2 - done.size,
            all: 2,
            latest_unsorted_month: "2026-09",
          }),
        ),
      ),
      http.put("/api/v1/transactions/:id/triage", ({ params }) => {
        done.add(String(params.id));
        return HttpResponse.json(undoOf(String(params.id)));
      }),
      http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
        const body = (await request.json()) as (typeof restored)[number];
        restored.push(body);
        body.previous.forEach((p) => done.delete(p.id));
        return HttpResponse.json({});
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    (
      await screen.findByRole("combobox", {
        name: /Category for Corner Grocer/,
      })
    ).focus();
    await user.keyboard("{Enter}fo{Enter}");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
      ).toHaveFocus(),
    );
    await user.keyboard("{Enter}fo{Enter}");
    await screen.findByText(/September is fully categorised/);
    await user.keyboard("{Meta>}z{/Meta}");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
      ).toHaveFocus(),
    );
    expect(restored.map((r) => r.previous[0]!.id)).toEqual(["t2"]);
    await user.keyboard("{Meta>}z{/Meta}");
    await waitFor(() => expect(restored).toHaveLength(2));
    expect(restored[1]!.previous[0]!.id).toBe("t1");
  });
});

test("a toast's Undo restores its own entry, not the newest", async () => {
  const snap = (id: string) => ({
    id,
    classification: null,
    category_id: null,
    triage_source: null,
    rule_id: null,
    suggested_rule_id: null,
    transfer_peer_id: null,
  });
  const restored: unknown[] = [];
  server.use(
    http.put("/api/v1/transactions/:id/triage", ({ params }) =>
      HttpResponse.json({
        previous: [snap(String(params.id))],
        rule: null,
        applied: 0,
      }),
    ),
    http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
      restored.push(await request.json());
      return HttpResponse.json({});
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("{Enter}fo{Enter}");
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
    ).toHaveFocus(),
  );
  await user.keyboard("{Enter}fo{Enter}");
  // Two sortings with the same wording: both toasts stay, each with its own Undo.
  const undos = await screen.findAllByRole("button", { name: "Undo" });
  expect(undos).toHaveLength(2);
  await user.click(undos[0]!);
  await waitFor(() => expect(restored).toHaveLength(1));
  expect(restored[0]).toEqual({ previous: [snap("t1")] });
  // The newest entry is still on the stack for Cmd+Z.
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() => expect(restored).toHaveLength(2));
  expect(restored[1]).toEqual({ previous: [snap("t2")] });
});

test("after an undo the list is marked stale without refetching under the person", async () => {
  let gets = 0;
  server.use(
    http.get("/api/v1/transactions", () => {
      gets += 1;
      return HttpResponse.json(page(rows, { total: 4 }));
    }),
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({
        previous: [
          {
            id: "t1",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      }),
    ),
    http.post("/api/v1/transactions/triage/restore", () =>
      HttpResponse.json({}),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("{Enter}fo{Enter}");
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await new Promise((r) => setTimeout(r, 80));
  // Not refetched straight away: the optimistic rows stay put...
  expect(gets).toBe(1);
  // ...but stale, so coming back to the list brings back what the snapshot cannot, such as
  // a transfer pair's ⇄ label.
  await user.click(screen.getByRole("button", { name: "Previous month" }));
  await waitFor(() => expect(gets).toBe(2));
  await user.click(await screen.findByRole("button", { name: "Next month" }));
  await waitFor(() => expect(gets).toBe(3));
});

describe("with Hide amounts on", () => {
  beforeEach(() => localStorage.setItem("finpanel.hideAmounts", "true"));
  afterEach(() => localStorage.removeItem("finpanel.hideAmounts"));

  test("a transaction's own amount stays readable: triage needs it", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    const row = within(grid)
      .getByRole("combobox", { name: /Category for Corner Grocer/ })
      .closest("tr") as HTMLElement;
    const amount = within(row).getByText("\u2212€42.10");
    expect(amount.closest('[aria-hidden="true"]')).toBeNull();
    expect(within(row).queryByText("hidden")).not.toBeInTheDocument();
  });
});

describe("the current outcome in the picker", () => {
  test("opening lands on the first option the row does not have", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    box.focus();
    await user.keyboard("{Enter}");
    const current = screen.getByRole("option", { name: /Food, current/ });
    expect(current).toHaveAttribute("aria-selected", "false");
    const landed = document.getElementById(
      box.getAttribute("aria-activedescendant")!,
    );
    expect(landed).toHaveAccessibleName("Rent");
  });

  test("picking the current outcome just closes: no call, no toast", async () => {
    let calls = 0;
    server.use(
      http.put("/api/v1/transactions/t3/triage", () => {
        calls += 1;
        return HttpResponse.json(emptyUndo);
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    await user.click(box);
    await user.click(screen.getByRole("option", { name: /Food, current/ }));
    expect(box).toHaveAttribute("aria-expanded", "false");
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(0);
    expect(screen.queryByText("Food assigned")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Undo" }),
    ).not.toBeInTheDocument();
  });
});

describe("No category in the picker", () => {
  test("a row with an outcome offers it first, set apart, muted and never checked", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("combobox", { name: /Category for EDP/ }),
    );
    const list = screen.getByRole("listbox");
    const options = within(list).getAllByRole("option");
    expect(options[0]).toHaveAccessibleName("No category");
    expect(options[0]).toHaveClass("text-text-muted");
    expect(options[0]).toHaveAttribute("aria-selected", "false");
    // A hairline under it, hidden from assistive tech; no heading.
    const divider = options[0]!.nextElementSibling;
    expect(divider).toHaveAttribute("aria-hidden", "true");
    expect(divider).toHaveClass("h-px", "bg-border");
    expect(within(list).queryAllByRole("group")).toHaveLength(0);
  });

  test("a row to categorise has none", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("combobox", {
        name: /Category for Corner Grocer/,
      }),
    );
    expect(
      within(screen.getByRole("listbox")).queryByRole("option", {
        name: "No category",
      }),
    ).not.toBeInTheDocument();
  });

  test("typing a filter leaves it out", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    box.focus();
    await user.keyboard("{Enter}no");
    expect(
      within(screen.getByRole("listbox")).queryByRole("option", {
        name: "No category",
      }),
    ).not.toBeInTheDocument();
  });

  test("↑ reaches it and ↵ takes the outcome away, with Undo", async () => {
    const hits: string[] = [];
    server.use(
      http.delete("/api/v1/transactions/:id/triage", ({ params }) => {
        hits.push(String(params.id));
        return HttpResponse.json(emptyUndo);
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    box.focus();
    // Lands on Rent (Food is current); up past Food to No category.
    await user.keyboard("{Enter}{ArrowUp}{ArrowUp}");
    expect(
      document.getElementById(box.getAttribute("aria-activedescendant")!),
    ).toHaveAccessibleName("No category");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(hits).toEqual(["t3"]));
    expect(box).toHaveAttribute("aria-expanded", "false");
    expect(await screen.findByText("Cleared")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  test("with Shift it still only clears: no rule dialog", async () => {
    const hits: string[] = [];
    server.use(
      http.delete("/api/v1/transactions/:id/triage", ({ params }) => {
        hits.push(String(params.id));
        return HttpResponse.json(emptyUndo);
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    box.focus();
    await user.keyboard("{Enter}{ArrowUp}{ArrowUp}{Shift>}{Enter}{/Shift}");
    await waitFor(() => expect(hits).toEqual(["t3"]));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("the keyboard, found", () => {
  test("the footer says what the keys do while the table has focus, and how to start when not", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    const row = box.closest("tr")!;
    const keys = "↑↓ move · ↵ categorise · O open · ⌫ no category · ⌘Z undo";
    const start =
      "Click a row for its details · Tab to the rows to use the keyboard";
    // The first row takes focus on arrival, so the keys work straight away.
    await waitFor(() => expect(box).toHaveFocus());
    expect(screen.getByText(keys)).toBeInTheDocument();
    expect(row.className).toMatch(/inset_3px/);
    // Focus elsewhere: no active-row bar, since the keys would not act on it.
    box.blur();
    expect(await screen.findByText(start)).toBeInTheDocument();
    expect(screen.queryByText(keys)).not.toBeInTheDocument();
    expect(row.className).not.toMatch(/inset_3px/);
    box.focus();
    expect(await screen.findByText(keys)).toBeInTheDocument();
    expect(row.className).toMatch(/inset_3px/);
  });

  test("a click in a row's checkbox cell puts the keyboard on it; one on its text opens its view", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const first = await screen.findByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    await waitFor(() => expect(first).toHaveFocus());
    first.blur();
    expect(
      await screen.findByText(
        "Click a row for its details · Tab to the rows to use the keyboard",
      ),
    ).toBeInTheDocument();
    // A near miss beside a control - not on it - gives the row the keyboard.
    const rows = screen.getAllByRole("combobox", { name: /Category for/ });
    const second = rows[1]!;
    await user.click(
      within(second.closest("tr")!).getAllByRole("gridcell")[0]!,
    );
    expect(second).toHaveFocus();
    // The row's text opens its view; closing it gives the keyboard to that row.
    const row = first.closest("tr")!;
    await user.click(within(row).getByText("Corner Grocer"));
    const view = await screen.findByRole("dialog", { name: "Corner Grocer" });
    await user.click(within(view).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(first).toHaveFocus());
  });

  test("Space in an open picker keeps it open", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    box.focus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByText("↑↓ choose · ↵ assign · ⇧↵ assign + rule · Esc close"),
    ).toBeInTheDocument();
    await user.keyboard(" ");
    expect(box).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("checkbox", { name: "Select Corner Grocer" }),
    ).not.toBeChecked();
  });
});

test("a pending row explains itself on hover and to assistive tech", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const note = await screen.findByText("Bank still processing");
  const why =
    "The bank is still processing this. You can categorise it once it’s done — the amount may change, or it may disappear.";
  const focusable = note.closest("[tabindex]") as HTMLElement;
  expect(focusable).toHaveAccessibleDescription(why);
  expect(within(focusable).getByText("Pending")).toBeInTheDocument();
  await user.hover(focusable);
  expect(
    await screen.findByText(why, { selector: "[aria-hidden] , span" }),
  ).toBeInTheDocument();
});

describe("money against a category's kind", () => {
  const refund = txn({
    id: "t20",
    description: "Zara refund",
    amount: "30.0000",
    classification: "categorised",
    category_id: "c-food",
    triage_source: "manual",
  });
  const reversal = txn({
    id: "t21",
    description: "Salary correction",
    amount: "-80.0000",
    classification: "categorised",
    category_id: "c-salary",
    triage_source: "manual",
  });
  const income = txn({
    id: "t22",
    description: "Payroll",
    amount: "2000.0000",
    classification: "categorised",
    category_id: "c-salary",
    triage_source: "manual",
  });
  const unsortedIn = txn({
    id: "t23",
    description: "Money in",
    amount: "15.0000",
  });
  beforeEach(() => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page([refund, reversal, income, unsortedIn], { total: 4 }),
        ),
      ),
    );
  });
  const rowOf = (name: RegExp) =>
    screen.getByRole("combobox", { name }).closest("tr") as HTMLElement;

  test("money in under an expense is a refund, money out under income a reversal; neither is green", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    await screen.findByRole("grid", { name: "Transactions" });
    const r = rowOf(/Zara refund/);
    const amount = within(r).getByText("+€30.00");
    expect(amount).not.toHaveClass("text-success");
    expect(amount.closest("td")).toHaveTextContent(/^refund\s*\+€30\.00$/);
    const v = rowOf(/Salary correction/);
    expect(within(v).getByText("−€80.00").closest("td")).toHaveTextContent(
      /^reversal\s*−€80\.00$/,
    );
    // Income under income, and money in not yet categorised, stay green and unlabelled.
    const pay = within(rowOf(/Payroll/)).getByText("+€2,000.00");
    expect(pay).toHaveClass("text-success");
    expect(pay.closest("td")).toHaveTextContent(/^\+€2,000\.00$/);
    expect(within(rowOf(/Money in/)).getByText("+€15.00")).toHaveClass(
      "text-success",
    );
  });

  test("assigning money in to an expense says it counts as a refund", async () => {
    server.use(
      http.put("/api/v1/transactions/t23/triage", () =>
        HttpResponse.json(emptyUndo),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    (await screen.findByRole("combobox", { name: /Money in/ })).focus();
    await user.keyboard("{Enter}food");
    // The picker said so before the pick; nothing blocks it.
    expect(
      screen.getByRole("option", { name: "Food as refund" }),
    ).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText("Food assigned as a refund"),
    ).toBeInTheDocument();
  });
});

test("the Rules tab wears the lightning; the views keep their counts apart", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const view = await screen.findByRole("button", { name: /By rule/ });
  expect(view.querySelector("svg")).toBeNull();
  const rules = screen.getByRole("tab", { name: "Rules" });
  expect(rules.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});

test("undoing a pick brings the rule's suggestions back to the top of the list", async () => {
  const suggesting = {
    id: "r2",
    pattern: "farmacia",
    action: "categorise",
    category_ids: ["c-health", "c-child"],
    month_shift: { months_earlier: 0, next_month_from_day: null },
    schedule: { frequency: "monthly", due_month: null },
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 3,
    matched_year: 2026,
    last_match: "2026-09-01",
    created_at: "2026-01-01T00:00:00Z",
  };
  server.use(
    http.get("/api/v1/rules", () => HttpResponse.json([suggesting])),
    http.put("/api/v1/transactions/t2/triage", () =>
      HttpResponse.json({
        previous: [
          {
            id: "t2",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: "r2",
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      }),
    ),
    http.post(
      "/api/v1/transactions/triage/restore",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const name = { name: /Category for Farmácia Silva/ };
  const box = await screen.findByRole("combobox", name);
  const suggestions = () =>
    within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .slice(0, 2)
      .map((o) => o.textContent);
  box.focus();
  await user.keyboard("{Enter}");
  expect(suggestions()).toEqual([
    expect.stringContaining("Health"),
    expect.stringContaining("Child"),
  ]);
  await user.keyboard("food{Enter}");
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(screen.getByRole("combobox", name)).toHaveTextContent("Choose"),
  );
  screen.getByRole("combobox", name).focus();
  await user.keyboard("{Enter}");
  expect(suggestions()).toEqual([
    expect.stringContaining("Health"),
    expect.stringContaining("Child"),
  ]);
});

test("No category shows the rule's suggestions again straight away, without a refetch", async () => {
  server.use(
    http.delete("/api/v1/transactions/t3/triage", () =>
      HttpResponse.json({
        previous: [
          {
            id: "t3",
            classification: "categorised",
            category_id: "c-food",
            triage_source: "rule",
            rule_id: "r1",
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
        shortlist: ["c-food"],
      }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const name = { name: /Category for EDP/ };
  await user.click(await screen.findByRole("combobox", name));
  await user.click(
    within(await screen.findByRole("listbox")).getByRole("option", {
      name: "No category",
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole("combobox", name)).toHaveTextContent("Choose"),
  );
  screen.getByRole("combobox", name).focus();
  await user.keyboard("{Enter}");
  expect(
    within(screen.getByRole("listbox")).getAllByRole("option")[0],
  ).toHaveAccessibleName("Food, suggested by a rule");
});

test("picking a rule's suggestion is the rule's doing: its lightning, Edit rule, no Create rule", async () => {
  const suggesting = {
    id: "r2",
    pattern: "farmacia",
    action: "categorise",
    category_ids: ["c-health", "c-child"],
    month_shift: { months_earlier: 0, next_month_from_day: null },
    schedule: { frequency: "monthly", due_month: null },
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 3,
    matched_year: 2026,
    last_match: "2026-09-01",
    created_at: "2026-01-01T00:00:00Z",
  };
  const suggested = rows.map((r) =>
    r.id === "t2"
      ? { ...r, suggested_rule: { id: "r2", pattern: "farmacia" } }
      : r,
  );
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page(suggested, { total: 4 })),
    ),
    http.get("/api/v1/rules", () => HttpResponse.json([suggesting])),
    http.put("/api/v1/transactions/t2/triage", () =>
      HttpResponse.json({ previous: [], rule: null, applied: 0 }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const box = await screen.findByRole("combobox", {
    name: /Category for Farmácia Silva/,
  });
  const row = box.closest("tr")!;
  box.focus();
  await user.keyboard("{Enter}{Enter}");
  expect(await screen.findByText("Health assigned")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Create rule" }),
  ).not.toBeInTheDocument();
  expect(within(row).getByTestId("set-automatically")).toBeInTheDocument();
  expect(within(row).getAllByRole("gridcell")[6]).toHaveTextContent("farmacia");
  await user.click(
    within(row).getByRole("button", { name: /More actions for Farmácia/ }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "Edit rule “farmacia”" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("menuitem", { name: "Create rule" }),
  ).not.toBeInTheDocument();
});

test("after No category, picking a suggestion again is still the rule's", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        {
          id: "r1",
          pattern: "edp",
          action: "categorise",
          category_ids: ["c-food", "c-rent"],
          month_shift: { months_earlier: 0, next_month_from_day: null },
          schedule: { frequency: "monthly", due_month: null },
          is_recurring: false,
          enabled: true,
          paused: false,
          matched_this_year: 3,
          matched_year: 2026,
          last_match: "2026-09-01",
          created_at: "2026-01-01T00:00:00Z",
        },
      ]),
    ),
    http.delete("/api/v1/transactions/t3/triage", () =>
      HttpResponse.json({
        previous: [],
        rule: null,
        applied: 0,
        shortlist: ["c-food", "c-rent"],
        suggested_rule: { id: "r1", pattern: "edp" },
      }),
    ),
    http.put("/api/v1/transactions/t3/triage", () =>
      HttpResponse.json({ previous: [], rule: null, applied: 0 }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const name = { name: /Category for EDP/ };
  const box = await screen.findByRole("combobox", name);
  const row = box.closest("tr")!;
  await user.click(box);
  await user.click(
    within(await screen.findByRole("listbox")).getByRole("option", {
      name: "No category",
    }),
  );
  await waitFor(() =>
    expect(within(row).queryByTestId("set-automatically")).toBeNull(),
  );
  screen.getByRole("combobox", name).focus();
  await user.keyboard("{Enter}{Enter}");
  await waitFor(() =>
    expect(within(row).getByTestId("set-automatically")).toBeInTheDocument(),
  );
  expect(within(row).getAllByRole("gridcell")[6]).toHaveTextContent("edp");
  expect(
    screen.queryByRole("button", { name: "Create rule" }),
  ).not.toBeInTheDocument();
});

describe("count in another month", () => {
  test("a booked row's menu offers it, after Create rule; a pending row has none", async () => {
    const manual = txn({
      id: "t30",
      description: "Lidl",
      classification: "categorised",
      category_id: "c-food",
      triage_source: "manual",
    });
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([...rows, manual], { total: 5 })),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /More actions for Lidl/ }),
    );
    const names = (await screen.findAllByRole("menuitem")).map(
      (i) => i.textContent,
    );
    // No Clear: the picker's No category takes an outcome away.
    expect(names).toEqual(["Create rule", "Count in another month"]);
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("button", { name: /More actions for Card purchase/ }),
    ).not.toBeInTheDocument();
  });

  test("saving in the dialog moves the entry and offers Undo", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 5) });
    let body: unknown;
    server.use(
      http.put("/api/v1/transactions/t1/month", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ previous: [], rule: null, applied: 0 });
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", {
        name: /More actions for Corner Grocer/,
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Count in another month" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Count in another month",
    });
    await user.selectOptions(
      within(dialog).getByLabelText("Counts in"),
      "2026-05",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(body).toEqual({ month: "2026-05" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    const toast = undo.closest('[role="status"]')!;
    expect(toast).toHaveTextContent("Corner Grocer now counts in May 2026");
    const live = Array.from(
      document.querySelectorAll<HTMLElement>('[role="status"].sr-only'),
    ).map((e) => e.textContent);
    expect(live).toContain("Corner Grocer now counts in May 2026");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Count in another month" }),
      ).not.toBeInTheDocument(),
    );
  });

  describe("focus after a month change", () => {
    const movedIn = (id: string, description: string) =>
      txn({
        id,
        description,
        effective_date: "2026-08-30",
        counts_in_month: "2026-09",
        counts_in_source: "manual",
      });

    async function moveAway(list: ReturnType<typeof txn>[], name: RegExp) {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 5) });
      server.use(
        http.get("/api/v1/transactions", () =>
          HttpResponse.json(page(list, { total: list.length })),
        ),
        http.put("/api/v1/transactions/:id/month", () =>
          HttpResponse.json({ previous: [], rule: null, applied: 0 }),
        ),
        http.post("/api/v1/transactions/triage/restore", () =>
          HttpResponse.json({}),
        ),
      );
      const { user } = renderExpenses("/expenses?month=2026-09&view=all");
      await user.click(await screen.findByRole("button", { name }));
      await user.click(
        await screen.findByRole("menuitem", { name: "Count in another month" }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Count in another month",
      });
      await user.selectOptions(
        within(dialog).getByLabelText("Counts in"),
        "2026-10",
      );
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Count in another month" }),
        ).not.toBeInTheDocument(),
      );
    }

    test("a moved-in row that moves away hands focus to the row now at its index", async () => {
      await moveAway(
        [
          txn({ id: "a1", description: "Alpha" }),
          movedIn("m1", "Gym"),
          txn({ id: "b1", description: "Beta" }),
        ],
        /More actions for Gym/,
      );
      expect(screen.queryByText("Gym")).not.toBeInTheDocument();
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: /for Beta/ }),
        ).toHaveFocus(),
      );
    });

    test("Undo brings the moved-away row back", async () => {
      await moveAway(
        [txn({ id: "a1", description: "Alpha" }), movedIn("m1", "Gym")],
        /More actions for Gym/,
      );
      expect(screen.queryByText("Gym")).not.toBeInTheDocument();
      await userEvent.click(
        await screen.findByRole("button", { name: "Undo" }),
      );
      expect(await screen.findByText("Gym")).toBeInTheDocument();
    });

    test("when it was the only row, focus goes to the table", async () => {
      await moveAway([movedIn("m1", "Gym")], /More actions for Gym/);
      await waitFor(() => expect(screen.getByRole("grid")).toHaveFocus());
    });

    test("a row booked in this month that moves elsewhere stays, and focus is not taken", async () => {
      await moveAway(
        [
          txn({ id: "a1", description: "Alpha" }),
          txn({ id: "b1", description: "Beta", counts_in_month: "2026-09" }),
        ],
        /More actions for Beta/,
      );
      expect(screen.getByText("Beta")).toBeInTheDocument();
      // jsdom does not hand focus back from a closed <dialog>, so this proves only that
      // the table does not take it.
      expect(screen.getByRole("grid")).not.toHaveFocus();
    });
  });

  test("a row moved in shows its booked date and a Counts in note", async () => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page([
            txn({
              id: "m1",
              description: "Gym",
              effective_date: "2026-08-30",
              counts_in_month: "2026-09",
              counts_in_source: "manual",
            }),
            txn({
              id: "m2",
              description: "Insurance",
              effective_date: "2026-12-30",
              counts_in_month: "2027-01",
              counts_in_source: "rule",
            }),
          ]),
        ),
      ),
    );
    renderExpenses("/expenses?month=2026-09&view=all");
    const cell = (await screen.findByRole("combobox", { name: /for Gym/ }))
      .closest("tr")!
      .querySelectorAll("td")[1]!;
    expect(cell).toHaveTextContent("30 AugCounts in Sept");
    expect(cell).toHaveAttribute(
      "title",
      "Booked 30 Aug · counts in September · set by hand",
    );
    const other = screen
      .getByRole("combobox", { name: /for Insurance/ })
      .closest("tr")!
      .querySelectorAll("td")[1]!;
    expect(other).toHaveTextContent("30 DecCounts in Jan ’27");
    expect(other).toHaveAttribute(
      "title",
      "Booked 30 Dec · counts in January 2027 · set by rule",
    );
  });

  test("a row counted elsewhere is greyed by text only and keeps its controls", async () => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page([
            txn({
              id: "e1",
              description: "Salary",
              amount: "1500.0000",
              counts_in_month: "2026-10",
              counts_in_source: "manual",
              counted_elsewhere: true,
            }),
          ]),
        ),
      ),
    );
    renderExpenses("/expenses?month=2026-09&view=all");
    const picker = await screen.findByRole("combobox", { name: /for Salary/ });
    const tr = picker.closest("tr")!;
    expect(tr).toHaveClass("text-text-muted");
    expect(tr.className).not.toMatch(/opacity/);
    expect(tr.querySelectorAll("td")[1]).toHaveTextContent(
      "27 SeptCounts in Oct",
    );
    expect(within(tr).getByText("Salary")).not.toHaveClass("font-medium");
    expect(within(tr).getByText("+€1,500.00")).not.toHaveClass("text-success");
    expect(picker).toBeEnabled();
    expect(within(tr).getByRole("checkbox")).toBeEnabled();
  });
});

describe("link to recurring bill", () => {
  const bills = [
    BILL,
    {
      id: "b-tax",
      label: "Quarterly tax",
      amount: "120.00",
      currency: "EUR",
      schedule: { frequency: "quarterly", due_month: 2 },
    },
  ];
  const baseRule = {
    id: "r1",
    pattern: "edp",
    action: "categorise",
    category_ids: ["c-food"],
    month_shift: { months_earlier: 0, next_month_from_day: null },
    schedule: { frequency: "monthly", due_month: null },
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 3,
    matched_year: 2026,
    last_match: "2026-09-01",
    created_at: "2026-01-01T00:00:00Z",
  };
  const preview = {
    pattern: "corner grocer",
    matches: 1,
    unsorted_in_month: 1,
    samples: [],
    already_sorted: 0,
    already_sorted_samples: [],
    overlaps: [],
    moves_month: 0,
    adoptable: [],
    adoptable_ids: [],
    adoptable_total: 0,
  };

  function setup(entries = rows, rules: object[] = [baseRule], list = bills) {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page(entries, { total: entries.length })),
      ),
      http.get("/api/v1/rules/bills", () => HttpResponse.json(list)),
      http.get("/api/v1/rules", () => HttpResponse.json(rules)),
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    );
    return renderExpenses("/expenses?month=2026-09&view=all");
  }

  async function menuOf(
    user: ReturnType<typeof userEvent.setup>,
    description: string,
  ) {
    await user.click(
      await screen.findByRole("button", {
        name: new RegExp(`More actions for ${description}`),
      }),
    );
    return screen.findByRole("menu");
  }

  test("a booked money-out entry offers it right before Count in another month", async () => {
    const { user } = setup();
    const menu = await menuOf(user, "Corner Grocer");
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(names).toContain("Link to recurring bill");
    expect(names.indexOf("Link to recurring bill")).toBe(
      names.indexOf("Count in another month") - 1,
    );
  });

  test("an entry with a rule offers it after Edit rule", async () => {
    const { user } = setup();
    const menu = await menuOf(user, "EDP");
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(names.indexOf("Link to recurring bill")).toBeGreaterThan(
      names.findIndex((n) => n?.startsWith("Edit rule")),
    );
  });

  test.each([
    ["no recurring bill exists", { list: [] as typeof bills }],
    ["it is money in", { row: { amount: "42.1000" } }],
    ["it is excluded", { row: { classification: "excluded" as const } }],
  ])("is hidden when %s", async (_name, o) => {
    const entry = txn({
      id: "t9",
      description: "Odd One",
      ...("row" in o ? o.row : {}),
    });
    const { user } = setup([entry], [baseRule], "list" in o ? o.list : bills);
    const menu = await menuOf(user, "Odd One");
    expect(
      within(menu).queryByRole("menuitem", { name: "Link to recurring bill" }),
    ).toBeNull();
  });

  test("is hidden on a tracker's own account, which takes no household category", async () => {
    server.use(
      http.get("/api/v1/trackers", () =>
        HttpResponse.json([tracker({ account_ids: ["a-pottery"] })]),
      ),
    );
    const own = txn({
      id: "t-own",
      description: "Kiln hire",
      amount: "-35.0000",
      account_id: "a-pottery",
    });
    const { user } = setup([own, ...rows]);
    const menu = await menuOf(user, "Kiln hire");
    expect(
      within(menu).queryByRole("menuitem", { name: "Link to recurring bill" }),
    ).toBeNull();
    await user.keyboard("{Escape}");
    // Another account's entry still offers it.
    const other = await menuOf(user, "Corner Grocer");
    expect(
      within(other).getByRole("menuitem", { name: "Link to recurring bill" }),
    ).toBeInTheDocument();
  });

  test("is hidden when the entry's rule is already a recurring bill", async () => {
    const { user } = setup(rows, [{ ...baseRule, is_recurring: true }]);
    const menu = await menuOf(user, "EDP");
    expect(
      within(menu).queryByRole("menuitem", { name: "Link to recurring bill" }),
    ).toBeNull();
  });

  test("choosing a bill opens the rule dialog in link mode", async () => {
    const { user } = setup();
    await user.click(
      within(await menuOf(user, "Corner Grocer")).getByRole("menuitem", {
        name: "Link to recurring bill",
      }),
    );
    const chooser = await screen.findByRole("dialog", {
      name: "Link to recurring bill",
    });
    await user.click(
      within(chooser).getByRole("button", { name: /Quarterly tax/ }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Create rule for Quarterly tax",
      }),
    ).toBeInTheDocument();
  });

  test("a rule-sorted entry opens merge mode", async () => {
    const { user } = setup();
    await user.click(
      within(await menuOf(user, "EDP")).getByRole("menuitem", {
        name: "Link to recurring bill",
      }),
    );
    const chooser = await screen.findByRole("dialog", {
      name: "Link to recurring bill",
    });
    await user.click(
      within(chooser).getByRole("button", { name: /Car insurance/ }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Edit rule for Car insurance",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull();
  });
});

describe("a category link", () => {
  const FOOD = "0192f3a4-5b6c-7d8e-9f01-23456789abcd";
  const food = (o: Parameters<typeof txn>[0]) =>
    txn({ classification: "categorised", category_id: FOOD, ...o });

  test("arriving with category= filters the list to it, counting in the month only", async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get("/api/v1/transactions", ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json(page(rows));
      }),
    );
    renderExpenses(`/expenses?month=2026-09&view=all&category=${FOOD}`);
    await screen.findByText("Corner Grocer");
    const last = seen.at(-1)!;
    expect(last.get("category_id")).toBe(FOOD);
    expect(last.get("include_booked_elsewhere")).toBe("false");
    expect(last.get("month")).toBe("2026-09");
  });

  test("without a category the list still shows entries booked here that count elsewhere", async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get("/api/v1/transactions", ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json(page(rows));
      }),
    );
    renderExpenses("/expenses?month=2026-09&view=all");
    await screen.findByText("Corner Grocer");
    expect(seen.at(-1)!.has("include_booked_elsewhere")).toBe(false);
  });

  test("the list a Paid link opens sums to the Paid figure; a greyed row is left out of it", async () => {
    // The API honours include_booked_elsewhere=false, as the backend test proves.
    const all = [
      food({ id: "f1", description: "Power", amount: "-60.0000" }),
      food({ id: "f2", description: "Water", amount: "-15.5000" }),
      food({
        id: "f3",
        description: "Late bill",
        amount: "-99.0000",
        counts_in_month: "2026-10",
        counted_elsewhere: true,
      }),
    ];
    server.use(
      http.get("/api/v1/transactions", ({ request }) => {
        const u = new URL(request.url).searchParams;
        const items =
          u.get("include_booked_elsewhere") === "false"
            ? all.filter((r) => !r.counted_elsewhere)
            : all;
        return HttpResponse.json(page(items));
      }),
    );
    renderExpenses(`/expenses?month=2026-09&view=all&category=${FOOD}`);
    await screen.findByText("Power");
    expect(screen.getByText("Water")).toBeInTheDocument();
    expect(screen.queryByText("Late bill")).not.toBeInTheDocument();
    // The listed amounts are exactly the rows the category's month total sums.
    expect(screen.getByText("−€60.00")).toBeInTheDocument();
    expect(screen.getByText("−€15.50")).toBeInTheDocument();
    expect(screen.queryByText("−€99.00")).not.toBeInTheDocument();
  });

  test("changing the category filter moves the URL's category; clearing it drops it", async () => {
    const RENT = "0192f3a4-5b6c-7d8e-9f01-23456789abce";
    server.use(
      http.get("/api/v1/categories", () =>
        HttpResponse.json([
          { ...CATEGORIES[0]!, id: FOOD },
          { ...CATEGORIES[1]!, id: RENT },
        ]),
      ),
    );
    const { router, user } = renderExpenses(
      `/expenses?month=2026-09&view=all&category=${FOOD}`,
    );
    await screen.findByText("Corner Grocer");
    await user.selectOptions(screen.getByLabelText("Category"), RENT);
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        category: RENT,
      }),
    );
    await user.selectOptions(screen.getByLabelText("Category"), "");
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty("category"),
    );
  });
});
