import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { formatMoney } from "@/shared/format";
import { page, txn } from "../fixtures";
import { renderExpenses } from "../testing";
import { CATEGORIES } from "../fixtures";
import { TRACKER_CATEGORIES, tracker } from "@/features/trackers/fixtures";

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

test("lists rules with outcome, usage and state; disabling never re-applies", async () => {
  let patch: unknown;
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule(),
        rule({
          id: "r2",
          pattern: "edp",
          action: "categorise",
          category_ids: ["c-old"],
          paused: true,
          is_recurring: true,
        }),
      ]),
    ),
    http.patch("/api/v1/rules/r1", async ({ request }) => {
      patch = await request.json();
      return HttpResponse.json({ rule: rule({ enabled: false }), applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await screen.findAllByText("🍽️ Food");
  const rows = within(table).getAllByRole("row");
  const edp = rows[1]!;
  const corner = rows[2]!;
  expect(within(corner).getByText("🍽️ Food")).toBeInTheDocument();
  expect(
    within(corner).getByRole("link", {
      name: "Show the 23 entries “village grocer” matched in 2026",
    }),
  ).toHaveTextContent("23");
  expect(
    within(edp).getByText("Paused: category archived"),
  ).toBeInTheDocument();
  expect(within(edp).getByText("Recurring")).toBeInTheDocument();
  await user.click(within(corner).getByRole("switch"));
  await waitFor(() => expect(patch).toEqual({ enabled: false, apply: false }));
});

test("⋯ holds Delete alone; deleting asks first and explains what happens to sorted entries", async () => {
  let deleted = false;
  server.use(
    http.get("/api/v1/rules", () => HttpResponse.json([rule()])),
    http.delete("/api/v1/rules/r1", () => {
      deleted = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = renderExpenses("/expenses/rules?month=2026-09");
  await user.click(
    await screen.findByRole("button", {
      name: "More actions for village grocer",
    }),
  );
  // Its only action: Edit is the view's pencil, and there is no View.
  expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
    "Delete",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(
    "Entries this rule categorised keep their category.",
  );
  await user.click(within(dialog).getByRole("button", { name: "Delete rule" }));
  await waitFor(() => expect(deleted).toBe(true));
});

test("no rules yet explains how to make one", async () => {
  renderExpenses("/expenses/rules?month=2026-09");
  expect(
    await screen.findByRole("heading", { name: "No rules yet" }),
  ).toBeInTheDocument();
});

test("enabling a rule applies it; search filters by pattern; the filter chip clears", async () => {
  let patch: unknown;
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({ enabled: false }),
        rule({ id: "r2", pattern: "edp" }),
      ]),
    ),
    http.patch("/api/v1/rules/r1", async ({ request }) => {
      patch = await request.json();
      return HttpResponse.json({ rule: rule(), applied: 2 });
    }),
  );
  const { user } = renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await user.click((await within(table).findAllByRole("switch"))[1]!);
  await waitFor(() => expect(patch).toEqual({ enabled: true, apply: true }));
  await user.type(
    screen.getByRole("searchbox", { name: "Search rules" }),
    "edp",
  );
  expect(within(table).queryByText("village grocer")).not.toBeInTheDocument();
  expect(within(table).getByText("edp")).toBeInTheDocument();
});

test("the matched count opens the entries it counted: the rule and its year, keeping the month", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      // The server's year, not the browser's: the link uses matched_year.
      HttpResponse.json([rule({ matched_this_year: 2, matched_year: 2025 })]),
    ),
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
  const link = await screen.findByRole("link", {
    name: "Show the 2 entries “village grocer” matched in 2025",
  });
  const href = new URL(link.getAttribute("href")!, "http://finpanel.test");
  expect(href.pathname).toBe("/expenses");
  expect(Object.fromEntries(href.searchParams)).toEqual({
    month: "2026-09",
    rule: "r1",
    year: "2025",
  });
  await user.click(link);
  expect(
    await screen.findByText("2 entries matched by “village grocer” in 2025"),
  ).toBeInTheDocument();
  expect(router.state.location.search).not.toHaveProperty("view");
  // Entering rule mode pushed a history entry: the browser's Back returns to the Rules tab.
  router.history.back();
  expect(
    await screen.findByRole("table", { name: "Rules" }),
  ).toBeInTheDocument();
});

test("a rule that matched nothing this year shows 0 as text, not a link", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([rule({ matched_this_year: 0, last_match: null })]),
    ),
  );
  renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await within(table).findByText("🍽️ Food");
  const row = within(table).getAllByRole("row")[1]!;
  expect(within(row).queryByRole("link")).not.toBeInTheDocument();
  expect(within(row).getByText("0")).toHaveClass("text-text-muted");
});

test("the Counts in column shows the month shift of each rule", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({
          id: "a",
          pattern: "aaa",
          month_shift: { months_earlier: 2, next_month_from_day: null },
        }),
        rule({
          id: "b",
          pattern: "bbb",
          month_shift: { months_earlier: 1, next_month_from_day: null },
        }),
        rule({
          id: "c",
          pattern: "ccc",
          month_shift: { months_earlier: 0, next_month_from_day: 25 },
        }),
        rule({ id: "d", pattern: "ddd" }),
        rule({
          id: "e",
          pattern: "eee",
          enabled: false,
          month_shift: { months_earlier: 3, next_month_from_day: null },
        }),
      ]),
    ),
  );
  renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  expect(
    within(table).getByRole("columnheader", { name: "Counts in" }),
  ).toBeInTheDocument();
  await within(table).findByText("aaa");
  const rowOf = (p: string) =>
    within(table)
      .getAllByRole("row")
      .find((r) => within(r).queryByText(p))!;
  expect(
    within(rowOf("aaa")).getByText("2 months earlier"),
  ).toBeInTheDocument();
  expect(within(rowOf("bbb")).getByText("1 month earlier")).toBeInTheDocument();
  expect(
    within(rowOf("ccc")).getByText("Next month from day 25"),
  ).toBeInTheDocument();
  expect(within(rowOf("ddd")).queryByText(/earlier|Next month/)).toBeNull();
  const badge = within(rowOf("eee")).getByText("3 months earlier");
  expect(badge.parentElement).toHaveClass("text-text-muted");
});

test("a named rule shows its name over its match text, and its amount", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({
          id: "r1",
          pattern: "bluebird lettings",
          label: "Flat rent",
          amount: { value: "-700.0000", currency: "EUR" },
        }),
        rule({ id: "r2", pattern: "northwind energy" }),
      ]),
    ),
  );
  const { user } = renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await within(table).findByText("northwind energy");
  const headers = within(table)
    .getAllByRole("columnheader")
    .map((h) => h.textContent);
  expect(headers).toEqual(expect.arrayContaining(["Rule", "Amount"]));
  expect(headers).not.toContain("Match");
  const [, rent, energy] = within(table).getAllByRole("row");
  expect(within(rent!).getByText("Flat rent")).toBeInTheDocument();
  expect(within(rent!).getByText("bluebird lettings")).toBeInTheDocument();
  // Enabled, Rule, Amount: the amount is signed like the entries it matches.
  const amountCell = (row: HTMLElement) => within(row).getAllByRole("cell")[2]!;
  expect(amountCell(rent!)).toHaveTextContent(
    formatMoney("-700.0000", "EUR", "en-GB", { signDisplay: "exceptZero" }),
  );
  expect(amountCell(energy!).textContent).toBe("");
  expect(
    within(rent!).getByRole("switch", { name: "Enable rule Flat rent" }),
  ).toBeInTheDocument();
  expect(
    within(rent!).getByRole("button", { name: "More actions for Flat rent" }),
  ).toBeInTheDocument();
  await user.type(
    screen.getByRole("searchbox", { name: "Search rules" }),
    "flat",
  );
  await waitFor(() =>
    expect(within(table).getAllByRole("row")).toHaveLength(2),
  );
  expect(within(table).getByText("Flat rent")).toBeInTheDocument();
});

test("two rules on one text sit together, the one for any amount first, told apart by amount", async () => {
  const minus999 = formatMoney("-9.9900", "EUR", "en-GB", {
    signDisplay: "exceptZero",
  });
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({
          id: "s2",
          pattern: "streamly",
          amount: { value: "-9.9900", currency: "EUR" },
        }),
        rule({ id: "z", pattern: "zeta" }),
        rule({
          id: "s3",
          pattern: "streamly",
          amount: { value: "-19.9900", currency: "EUR" },
        }),
        rule({ id: "s1", pattern: "streamly" }),
        rule({ id: "a", pattern: "acme gym" }),
      ]),
    ),
  );
  renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await within(table).findByText("zeta");
  const switches = within(table).getAllByRole("switch");
  // Ordered by name, then for any amount first, then by amount (the most money out first).
  const patterns = switches.map(
    (s) => s.closest("tr")!.querySelector("code")!.textContent,
  );
  expect(patterns).toEqual([
    "acme gym",
    "streamly",
    "streamly",
    "streamly",
    "zeta",
  ]);
  expect(switches[1]).toHaveAccessibleName("Enable rule streamly");
  expect(switches[2]).toHaveAccessibleName(
    `Enable rule streamly at ${formatMoney("-19.9900", "EUR", "en-GB", { signDisplay: "exceptZero" })}`,
  );
  expect(switches[3]).toHaveAccessibleName(
    `Enable rule streamly at ${minus999}`,
  );
  expect(
    within(table).getByRole("button", {
      name: `More actions for streamly at ${minus999}`,
    }),
  ).toBeInTheDocument();
});

test("the Recurring column shows the schedule on two lines, and a monthly rule as before", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({ id: "r1", pattern: "monthly one", is_recurring: true }),
        rule({
          id: "r2",
          pattern: "quarterly one",
          is_recurring: true,
          schedule: { frequency: "quarterly", due_month: 2 },
        }),
        rule({
          id: "r3",
          pattern: "yearly one",
          is_recurring: true,
          schedule: { frequency: "yearly", due_month: 3 },
        }),
        rule({
          id: "r4",
          pattern: "plain",
          schedule: { frequency: "monthly", due_month: null },
        }),
      ]),
    ),
  );
  renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await within(table).findByText("Every 3 months");
  const rows = within(table).getAllByRole("row");
  const cell = (pattern: string) =>
    rows.find((r) => within(r).queryByText(pattern))!;
  expect(
    within(cell("quarterly one")).getByText("Every 3 months"),
  ).toBeVisible();
  expect(
    within(cell("quarterly one")).getByText("Feb, May, Aug, Nov"),
  ).toBeVisible();
  expect(within(cell("yearly one")).getByText("Every year")).toBeVisible();
  expect(within(cell("yearly one")).getByText("Mar")).toBeVisible();
  expect(within(cell("monthly one")).getByText("Recurring")).toBeVisible();
  expect(within(cell("monthly one")).queryByText(/Every/)).toBeNull();
  expect(within(cell("plain")).queryByText("Recurring")).toBeNull();
});

describe("a rule into a tracker's category", () => {
  const withTrackers = () =>
    server.use(
      http.get("/api/v1/trackers", () =>
        HttpResponse.json([
          tracker({ id: "tr-cabin", name: "Cabin build", account_ids: [] }),
          tracker({ id: "tr-pottery", name: "Pottery stall", sort_order: 1 }),
        ]),
      ),
      http.get("/api/v1/categories", () =>
        HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
      ),
      http.post("/api/v1/rules/preview", () =>
        HttpResponse.json({
          pattern: "sawmill",
          matches: 0,
          unsorted_in_month: 0,
          samples: [],
          already_sorted: 0,
          already_sorted_samples: [],
          overlaps: [],
        }),
      ),
      http.get("/api/v1/rules", () =>
        HttpResponse.json([
          rule({
            id: "r9",
            pattern: "sawmill",
            category_ids: ["c-timber"],
            matched_this_year: 0,
          }),
          rule({ id: "r1" }),
        ]),
      ),
    );

  test("its outcome reads Tracker › Category, and the search answers to the tracker's name", async () => {
    withTrackers();
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await screen.findByRole("table", { name: "Rules" });
    expect(await within(table).findByText(/Cabin build ›/)).toHaveTextContent(
      "Cabin build › 🪵 Timber",
    );
    await user.type(
      screen.getByRole("searchbox", { name: "Search rules" }),
      "cabin",
    );
    expect(within(table).getByText("sawmill")).toBeInTheDocument();
    expect(within(table).queryByText("village grocer")).not.toBeInTheDocument();
  });

  test("a tracker rule that lists nothing here points to the tracker's page", async () => {
    withTrackers();
    renderExpenses("/expenses/rules?month=2026-09");
    const table = await screen.findByRole("table", { name: "Rules" });
    await within(table).findByText(/Cabin build ›/);
    const tip = within(table).getByRole("button", {
      name: "Where are its entries?",
    });
    expect(tip).toHaveAccessibleDescription(
      "Its entries aren’t listed in Expenses: see them on Cabin build’s page.",
    );
  });

  test("editing a rule offers tracker categories in a group named for the tracker", async () => {
    withTrackers();
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await screen.findByRole("table", { name: "Rules" });
    await within(table).findByText(/Cabin build ›/);
    await user.click(within(table).getByRole("button", { name: "sawmill" }));
    await user.click(await screen.findByRole("button", { name: "Edit rule" }));
    const outcome = await screen.findByRole("combobox", { name: "Category" });
    const group = await within(outcome).findByRole("group", {
      name: "Pottery stall",
    });
    expect(within(group).getByRole("option", { name: "🧱 Clay" })).toBeTruthy();
  });

  test("editing a rule in an archived tracker's category keeps that category selected", async () => {
    withTrackers();
    server.use(
      http.get("/api/v1/trackers", () =>
        HttpResponse.json([
          tracker({
            id: "tr-cabin",
            name: "Cabin build",
            account_ids: [],
            archived_at: "2026-01-01T00:00:00Z",
          }),
        ]),
      ),
      http.get("/api/v1/categories", () =>
        HttpResponse.json(
          [...CATEGORIES, ...TRACKER_CATEGORIES].map((c) =>
            c.id === "c-timber"
              ? { ...c, archived_at: "2026-01-01T00:00:00Z" }
              : c,
          ),
        ),
      ),
    );
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    const table = await screen.findByRole("table", { name: "Rules" });
    await within(table).findByText(/Cabin build ›/);
    await user.click(within(table).getByRole("button", { name: "sawmill" }));
    await user.click(await screen.findByRole("button", { name: "Edit rule" }));
    const category = await screen.findByRole("combobox", { name: "Category" });
    await waitFor(() =>
      expect(category).toHaveDisplayValue("Cabin build › 🪵 Timber (archived)"),
    );
  });
});
