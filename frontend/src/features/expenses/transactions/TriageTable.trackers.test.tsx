import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { CATEGORIES, counts, page, summary, txn } from "../fixtures";
import { renderExpenses } from "../testing";
import { TRACKER_CATEGORIES, tracker } from "@/features/trackers/fixtures";
import { renderTrackerEntries } from "@/features/trackers/testing";

// jsdom lays nothing out: the toolbar's measured width is set here, wide.
vi.mock("@/shared/useElementWidth", async (original) => ({
  ...(await original<typeof import("@/shared/useElementWidth")>()),
  useElementWidth: () => [() => {}, 4000] as const,
}));

// Pottery stall counts nothing in Expenses; Cabin build counts its spending under Rent.
const POTTERY = tracker({ id: "tr-pottery", name: "Pottery stall" });
const CABIN = tracker({
  id: "tr-cabin",
  name: "Cabin build",
  sort_order: 1,
  spending_counted_in: "c-rent",
  account_ids: [],
});

function setup(rows: ReturnType<typeof txn>[]) {
  server.use(
    http.get("/api/v1/trackers", () => HttpResponse.json([POTTERY, CABIN])),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
    http.get("/api/v1/transactions", () => HttpResponse.json(page(rows))),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ all: rows.length })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: rows.length })),
    ),
  );
  return renderExpenses("/expenses?month=2026-09&view=all");
}

const sales = txn({
  id: "t-sales",
  description: "Market day",
  amount: "120.0000",
  classification: "categorised",
  category_id: "c-sales",
  tracker_id: "tr-pottery",
});
const timber = txn({
  id: "t-timber",
  description: "Sawmill",
  amount: "-80.0000",
  classification: "categorised",
  category_id: "c-timber",
  tracker_id: "tr-cabin",
});
const ownAccount = txn({
  id: "t-own",
  description: "Kiln hire",
  amount: "-35.0000",
  account_id: "a-pottery",
  account_name: "Pottery account",
  tracker_id: "tr-pottery",
});

test("a tracker's category reads with its tracker's name in front, and says where it counts", async () => {
  setup([timber]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = await within(grid).findByRole("combobox", {
    name: /Category for Sawmill/,
  });
  expect(box).toHaveTextContent(/^Cabin build ›\s*🪵\s*Timber$/);
  // The whole outcome in words, and the household category the side counts under.
  expect(
    within(box).getAllByTitle(/^Cabin build › Timber · counts under/),
  ).toBeTruthy();
});

test("the tracker's name gives way only when the chip runs out of room, and its › stays", async () => {
  setup([timber]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = await within(grid).findByRole("combobox", {
    name: /Category for Sawmill/,
  });
  const name = within(box).getByText("Cabin build");
  // A percentage cap on a chip sized to its content always cut the name; it shrinks first
  // instead, and only once the chip is out of room.
  expect(name.className).not.toMatch(/max-w-/);
  expect(name).toHaveClass("truncate", "shrink-[1000]");
  const separator = name.nextElementSibling!;
  expect(separator).toHaveTextContent("›");
  expect(separator).toHaveClass("shrink-0");
});

test("an entry whose side isn't counted wears a Not counted badge and no green", async () => {
  setup([sales, timber]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const sawmill = (await within(grid).findByText("Sawmill")).closest("tr")!;
  // Cabin build counts spending under Rent: counted, no badge.
  expect(within(sawmill).queryByText("Not counted")).not.toBeInTheDocument();
  const market = within(grid).getByText("Market day").closest("tr")!;
  // Pottery stall counts no income: the badge, and the amount isn't green.
  expect(within(market).getByText("Not counted")).toBeInTheDocument();
  expect(within(market).getByText(/120/)).not.toHaveClass("text-success");
  expect(within(market).getByTitle(/in Pottery stall only/)).toBeTruthy();
});

test("a household entry has no badge", async () => {
  setup([
    txn({
      id: "h",
      description: "EDP",
      classification: "categorised",
      category_id: "c-food",
    }),
  ]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await within(grid).findByText("EDP");
  expect(within(grid).queryByText("Not counted")).not.toBeInTheDocument();
});

test("an uncategorised entry on a tracker's own account reads the tracker's name", async () => {
  setup([ownAccount]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = await within(grid).findByRole("combobox", {
    name: /Category for Kiln hire/,
  });
  expect(box).toHaveTextContent("Pottery stall");
});

test("the picker groups tracker categories under their names, household first", async () => {
  const { user } = setup([txn({ id: "g", description: "Corner Grocer" })]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    await within(grid).findByRole("combobox", { name: /Category for Corner/ }),
  );
  const list = await screen.findByRole("listbox");
  const groups = within(list).getAllByRole("group");
  expect(groups).toHaveLength(2);
  expect(groups[0]).toHaveAccessibleName("Pottery stall");
  expect(groups[1]).toHaveAccessibleName("Cabin build");
  expect(
    within(groups[0]!).getByRole("option", { name: /Sales/ }),
  ).toBeTruthy();
  expect(
    within(groups[1]!).getByRole("option", { name: /Timber, Cabin build/ }),
  ).toBeTruthy();
  // A household category stands outside every group.
  const food = within(list).getByRole("option", { name: /Food/ });
  expect(groups.some((g) => g.contains(food))).toBe(false);
});

test("an entry on a tracker's own account is offered that tracker's categories only", async () => {
  const { user } = setup([ownAccount]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    await within(grid).findByRole("combobox", { name: /Category for Kiln/ }),
  );
  const list = await screen.findByRole("listbox");
  const names = within(list)
    .getAllByRole("option")
    .map((o) => o.textContent ?? "");
  expect(names.some((n) => n.includes("Food"))).toBe(false);
  expect(names.some((n) => n.includes("Timber"))).toBe(false);
  expect(names.some((n) => n.includes("Clay"))).toBe(true);
  expect(names.some((n) => n.includes("Internal transfer"))).toBe(true);
  expect(names.some((n) => n.includes("Exclude"))).toBe(true);
});

describe("a tracker's page: entries without a date", () => {
  // Pottery stall owns "Pottery account"; "Everyday" is shared, its entries here through
  // one of the tracker's categories.
  const dated = txn({
    id: "t-bowl",
    description: "Bowl sale",
    amount: "84.0000",
    account_id: "a-pottery",
    account_name: "Pottery account",
    effective_date: "2025-05-10",
    counts_in_month: "2025-05",
    classification: "categorised",
    category_id: "c-sales",
    tracker_id: "tr-pottery",
    triage_source: "manual",
  });
  const ownDateless = txn({
    id: "t-shelf",
    description: "Kiln shelf",
    amount: "-45.0000",
    account_id: "a-pottery",
    account_name: "Pottery account",
    // The day it was added: never shown.
    effective_date: "2026-11-20",
    // A month that isn't the date's: a counts-in note would show, were it dated.
    counts_in_month: "2026-10",
    classification: "categorised",
    category_id: "c-clay",
    tracker_id: "tr-pottery",
    triage_source: "manual",
    source: "manual",
    date_known: false,
  });
  const sharedDateless = txn({
    ...ownDateless,
    id: "t-glaze",
    description: "Glaze tins",
    amount: "-60.0000",
    account_id: "a-everyday",
    account_name: "Everyday",
  });

  test("its date cell shows a dash named No date, and no counts-in line", async () => {
    renderTrackerEntries([dated, ownDateless]);
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    const row = (await within(grid).findByText("Kiln shelf")).closest("tr")!;
    const cell = within(row).getAllByRole("gridcell")[1]!;
    expect(cell).toHaveAttribute("title", "No date");
    expect(within(cell).getByText("—")).toHaveAttribute("aria-hidden", "true");
    expect(within(cell).getByText("No date")).toHaveClass("sr-only");
    expect(cell).not.toHaveTextContent(/Counts in/);
    expect(cell).not.toHaveTextContent(/20 Nov/);
  });

  test("its picker's name says no date where the date goes", async () => {
    renderTrackerEntries([sharedDateless]);
    expect(
      await screen.findByRole("combobox", {
        name: "Category for Glaze tins, −€60.00, no date",
      }),
    ).toBeInTheDocument();
  });

  test("a No date group header opens the dateless rows after dated ones", async () => {
    renderTrackerEntries([dated, ownDateless, sharedDateless]);
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    await within(grid).findByText("Kiln shelf");
    const header = within(grid).getByText("No date", { selector: "th" });
    expect(header).toHaveAttribute("scope", "rowgroup");
    // Every column of a tracker's table: it has no web search column.
    expect(header).toHaveAttribute("colspan", "7");
    // Its own group: the dateless rows under it, the dated one before it.
    const group = header.closest("tbody")!;
    expect(within(group).getByText("Kiln shelf")).toBeInTheDocument();
    expect(within(group).getByText("Glaze tins")).toBeInTheDocument();
    expect(within(group).queryByText("Bowl sale")).not.toBeInTheDocument();
  });

  test("no web search on a tracker's page: no magnifier, no column for it", async () => {
    renderTrackerEntries([{ ...dated, search_text: "Bowl sale" }, ownDateless]);
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    await within(grid).findByText("Bowl sale");
    expect(
      within(grid).queryByRole("button", { name: /^Search the web/ }),
    ).not.toBeInTheDocument();
    expect(
      within(grid).queryByRole("link", { name: /^Search the web/ }),
    ).not.toBeInTheDocument();
    // Select, date, description, amount, category, by rule, actions.
    expect(within(grid).getAllByRole("columnheader")).toHaveLength(7);
  });

  test("a list of dateless rows only has no header", async () => {
    renderTrackerEntries([ownDateless, sharedDateless]);
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    await within(grid).findByText("Kiln shelf");
    expect(
      within(grid).queryByText("No date", { selector: "th" }),
    ).not.toBeInTheDocument();
  });

  test("a page that starts inside the dateless block repeats the header", async () => {
    renderTrackerEntries([ownDateless], { page: { prev_cursor: "p1" } });
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    await within(grid).findByText("Kiln shelf");
    expect(
      within(grid).getByText("No date", { selector: "th" }),
    ).toBeInTheDocument();
  });

  test("its menu has no Count in another month, and no Clear anywhere", async () => {
    const { user } = renderTrackerEntries([dated, ownDateless, sharedDateless]);
    const items = async (description: string) => {
      await user.click(
        await screen.findByRole("button", {
          name: `More actions for ${description}`,
        }),
      );
      const menu = await screen.findByRole("menu");
      const names = within(menu)
        .getAllByRole("menuitem")
        .map((m) => m.textContent);
      await user.keyboard("{Escape}");
      return names;
    };
    expect(await items("Bowl sale")).toContain("Count in another month");
    const own = await items("Kiln shelf");
    expect(own).not.toContain("Count in another month");
    expect(own).not.toContain("Clear");
    const shared = await items("Glaze tins");
    expect(shared).not.toContain("Count in another month");
    expect(shared).not.toContain("Clear");
    // Edited from its view's pencil, never from the menu.
    expect(shared).not.toContain("Edit transaction");
    expect(shared).toContain("Delete transaction");
  });

  test("Delete clears a dateless row on its own account, never one from a shared account", async () => {
    const hits: string[] = [];
    server.use(
      http.delete("/api/v1/transactions/:id/triage", ({ params }) => {
        hits.push(String(params.id));
        return HttpResponse.json({ previous: [], rule: null, applied: 0 });
      }),
    );
    const { user } = renderTrackerEntries([ownDateless, sharedDateless]);
    (
      await screen.findByRole("combobox", { name: /Category for Glaze tins/ })
    ).focus();
    await user.keyboard("{Delete}");
    // The own account's row, after: once its request is in, the shared one's would be too.
    screen.getByRole("combobox", { name: /Category for Kiln shelf/ }).focus();
    await user.keyboard("{Delete}");
    await waitFor(() => expect(hits).toContain("t-shelf"));
    expect(hits).not.toContain("t-glaze");
  });

  test("on a shared account its picker offers the tracker's categories only, and says why", async () => {
    const { user } = renderTrackerEntries([sharedDateless]);
    await user.click(
      await screen.findByRole("combobox", { name: /Category for Glaze tins/ }),
    );
    const list = await screen.findByRole("listbox");
    const names = within(list)
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(names.some((n) => n.includes("Sales"))).toBe(true);
    expect(names.some((n) => n.includes("Clay"))).toBe(true);
    expect(names.some((n) => n.includes("Food"))).toBe(false);
    expect(names.some((n) => n.includes("Internal transfer"))).toBe(false);
    expect(names.some((n) => n.includes("Exclude"))).toBe(false);
    // It must keep one of the tracker's categories: no taking it away.
    expect(names).not.toContain("No category");
    const note =
      "It has no date, so it stays in one of Pottery stall's categories. Open it and give it a date with Edit transaction.";
    expect(screen.getAllByText(note).length).toBeGreaterThan(0);
    // Heard with the picker, not only seen under it.
    expect(
      screen.getByRole("combobox", { name: /Category for Glaze tins/ }),
    ).toHaveAccessibleDescription(note);
  });

  test("on its own account its picker is today's: categories, transfer, exclude", async () => {
    const { user } = renderTrackerEntries([ownDateless]);
    await user.click(
      await screen.findByRole("combobox", { name: /Category for Kiln shelf/ }),
    );
    const list = await screen.findByRole("listbox");
    const names = within(list)
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(names.some((n) => n.includes("Internal transfer"))).toBe(true);
    expect(names.some((n) => n.includes("Exclude"))).toBe(true);
    expect(names[0]).toBe("No category");
    expect(screen.queryByText(/It has no date/)).not.toBeInTheDocument();
  });

  test("the Category filter offers No category after All categories, sent as no_category", async () => {
    const { requests, user } = renderTrackerEntries([dated]);
    const filter = await screen.findByRole("combobox", { name: "Category" });
    await within(filter).findByRole("option", { name: /Clay/ });
    expect(
      within(filter)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["All categories", "No category", "🏺 Sales", "🧱 Clay"]);
    await user.selectOptions(filter, "none");
    await waitFor(() =>
      expect(requests.at(-1)?.get("no_category")).toBe("true"),
    );
    expect(requests.at(-1)?.has("category_id")).toBe(false);
  });

  test("a tracker with no account of its own has no No category filter", async () => {
    renderTrackerEntries([sharedDateless], {
      tracker: tracker({ account_ids: [] }),
    });
    const filter = await screen.findByRole("combobox", { name: "Category" });
    await within(filter).findByRole("option", { name: /Clay/ });
    expect(
      within(filter).queryByRole("option", { name: "No category" }),
    ).not.toBeInTheDocument();
  });
});
