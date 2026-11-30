import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { http, HttpResponse, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { BILL, CATEGORIES, page, txn } from "@/features/expenses/fixtures";
import type { Txn } from "@/features/expenses/api";
import { TrackersPage } from "./TrackersPage";
import { validateTrackersSearch } from "./search";
import {
  CABIN_ACCOUNT,
  EVERYDAY_ACCOUNT,
  figures,
  POTTERY_ACCOUNT,
  TRACKER_CATEGORIES,
  tracker,
} from "./fixtures";
import type { Tracker, TrackerFigures } from "./api";

type Setup = {
  trackers?: Tracker[];
  figures?: (period: string) => TrackerFigures;
  rows?: Txn[];
  accounts?: unknown[];
  /** The figures answer 500. */
  failFigures?: boolean;
};

/** Every request the page made to the figures and the tracker's list, by query string. */
let requests: { figures: URLSearchParams[]; txns: URLSearchParams[] };

function renderTracker(url: string, s: Setup = {}) {
  requests = { figures: [], txns: [] };
  server.use(
    http.get("/api/v1/trackers", () =>
      HttpResponse.json(s.trackers ?? [tracker()]),
    ),
    http.get("/api/v1/trackers/:id/figures", ({ request }) => {
      const q = new URL(request.url).searchParams;
      requests.figures.push(q);
      if (s.failFigures)
        return HttpResponse.json(
          { type: "x", title: "boom", status: 500, detail: "" },
          { status: 500 },
        );
      const period = q.get("period") ?? "all";
      return HttpResponse.json(
        s.figures ? s.figures(period) : figures({ period }),
      );
    }),
    http.get("/api/v1/transactions", ({ request }) => {
      const q = new URL(request.url).searchParams;
      requests.txns.push(q);
      return HttpResponse.json(page(s.rows ?? []));
    }),
    http.get("/api/v1/categories", ({ request }) => {
      const q = new URL(request.url).searchParams;
      return HttpResponse.json(
        q.get("include_trackers") === "true"
          ? [...CATEGORIES, ...TRACKER_CATEGORIES]
          : CATEGORIES,
      );
    }),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json(
        s.accounts ?? [POTTERY_ACCOUNT, EVERYDAY_ACCOUNT, CABIN_ACCOUNT],
      ),
    ),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Outlet />
      </TestProviders>
    ),
  });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: "/trackers/{-$tab}",
    validateSearch: validateTrackersSearch,
    component: TrackersPage,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}

beforeEach(() => localStorage.clear());

const ownRow = (o: Partial<Txn> = {}) =>
  txn({
    account_id: "a-pottery",
    account_name: "Pottery account",
    effective_date: "2025-05-10",
    counts_in_month: "2025-05",
    description: "Market day",
    amount: "84.0000",
    tracker_id: null,
    ...o,
  });

describe("TrackersPage figures", () => {
  test("a money-in tracker shows what it earned", async () => {
    renderTracker("/trackers/tr-pottery", {
      trackers: [tracker({ kind: "in" })],
      figures: (period) =>
        figures({
          period,
          kind: "in",
          earned: "940.0000",
          money_in: undefined,
          money_out: undefined,
          result: undefined,
        }),
    });
    const stats = await screen.findByTestId("tracker-figures");
    expect(within(stats).getByText("Earned")).toBeInTheDocument();
    expect(within(stats).getByText("€940.00")).toBeInTheDocument();
    expect(within(stats).queryByText("Spent")).not.toBeInTheDocument();
    expect(within(stats).queryByText("Result")).not.toBeInTheDocument();
  });

  test("a money-out tracker shows what it spent", async () => {
    renderTracker("/trackers/tr-pottery", {
      trackers: [tracker({ kind: "out" })],
      figures: (period) =>
        figures({
          period,
          kind: "out",
          spent: "1286.8200",
          money_in: undefined,
          money_out: undefined,
          result: undefined,
        }),
    });
    const stats = await screen.findByTestId("tracker-figures");
    expect(within(stats).getByText("Spent")).toBeInTheDocument();
    expect(within(stats).getByText("€1,286.82")).toBeInTheDocument();
    expect(within(stats).queryByText("Earned")).not.toBeInTheDocument();
  });

  test("a both tracker shows in, out and a signed, coloured result", async () => {
    renderTracker("/trackers/tr-pottery");
    const stats = await screen.findByTestId("tracker-figures");
    expect(within(stats).getByText("In")).toBeInTheDocument();
    expect(within(stats).getByText("€940.00")).toBeInTheDocument();
    expect(within(stats).getByText("Out")).toBeInTheDocument();
    expect(within(stats).getByText("€311.54")).toBeInTheDocument();
    const result = within(stats).getByText("+€628.46");
    expect(result).toHaveClass("text-success");
    // The legend names the two colours, for this kind only.
    expect(screen.getByTestId("tracker-legend")).toHaveTextContent(/In.*Out/);
  });

  test("pending entries and other currencies are noted, never totalled", async () => {
    renderTracker("/trackers/tr-pottery", {
      figures: (period) =>
        figures({ period, pending_total: "42.0000", other_currency: 2 }),
    });
    expect(await screen.findByText(/pending/)).toHaveTextContent(
      "€42.00 pending",
    );
    expect(
      screen.getByText("2 entries in other currencies are not included"),
    ).toBeInTheDocument();
  });

  test("the title names the tracker and the document title follows it", async () => {
    renderTracker("/trackers/tr-pottery");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Pottery stall" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(document.title).toMatch(/^Pottery stall · Trackers/),
    );
    expect(
      screen.getByRole("link", { name: "Edit Pottery stall in Admin" }),
    ).toHaveAttribute("href", expect.stringContaining("tracker=tr-pottery"));
  });

  test("the Edit link is an icon-only square, with no side padding to squeeze its icon", async () => {
    renderTracker("/trackers/tr-pottery");
    const edit = await screen.findByRole("link", {
      name: "Edit Pottery stall in Admin",
    });
    const classes = edit.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["h-10", "w-10"]));
    // A button's px-4 beside the square's px-0 wins in the stylesheet's order and leaves
    // the 16px icon 6px wide.
    expect(classes.filter((c) => /^px-/.test(c))).toEqual([]);
  });
});

describe("TrackersPage period", () => {
  test("defaults to All time, oldest year first and All time last", async () => {
    renderTracker("/trackers/tr-pottery");
    const group = await screen.findByRole("radiogroup", { name: "Period" });
    const options = within(group).getAllByRole("radio");
    expect(options.map((o) => o.textContent)).toEqual([
      "2024",
      "2025",
      "All time",
    ]);
    expect(
      within(group).getByRole("radio", { name: "All time" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(requests.figures[0]?.get("period")).toBe("all");
    expect(
      await screen.findByRole("heading", { level: 2, name: "All time" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Since Mar 2024")).toBeInTheDocument();
  });

  test("many years scroll inside the period frame, which the header's actions cap at the page's width", async () => {
    renderTracker("/trackers/tr-pottery", {
      figures: (period) =>
        figures({ period, years: [2021, 2022, 2023, 2024, 2025, 2026] }),
    });
    const group = await screen.findByRole("radiogroup", { name: "Period" });
    expect(group.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["max-w-full", "overflow-x-auto"]),
    );
    // The frame's max-w-full caps nothing unless its parent is capped too: the actions
    // grow to their content otherwise, and the page scrolls sideways on a phone.
    const actions = group.parentElement!;
    expect(actions.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["min-w-0", "max-w-full"]),
    );
  });

  test("choosing a year refetches its figures and entries and keeps it in the URL", async () => {
    const { router, user } = renderTracker("/trackers/tr-pottery");
    const group = await screen.findByRole("radiogroup", { name: "Period" });
    await user.click(within(group).getByRole("radio", { name: "2025" }));
    await waitFor(() =>
      expect(requests.figures.at(-1)?.get("period")).toBe("2025"),
    );
    await waitFor(() =>
      expect(requests.txns.at(-1)?.get("period")).toBe("2025"),
    );
    expect(requests.txns.at(-1)?.get("tracker_id")).toBe("tr-pottery");
    // A tracker's list takes a period, never Expenses' month, view or rule.
    for (const key of ["month", "year", "view", "rule_id"])
      expect(requests.txns.at(-1)?.has(key)).toBe(false);
    expect(router.state.location.search).toMatchObject({ period: 2025 });
    expect(localStorage.getItem("finpanel.trackerPeriod.tr-pottery")).toBe(
      "2025",
    );
    expect(
      await screen.findByRole("heading", { level: 2, name: "2025" }),
    ).toBeInTheDocument();
  });

  test("a year it was last left on is where it opens", async () => {
    localStorage.setItem("finpanel.trackerPeriod.tr-pottery", "2024");
    renderTracker("/trackers/tr-pottery");
    await waitFor(() =>
      expect(requests.figures[0]?.get("period")).toBe("2024"),
    );
  });

  test("a year with no entries falls back to All time", async () => {
    const { router } = renderTracker("/trackers/tr-pottery?period=2019");
    const group = await screen.findByRole("radiogroup", { name: "Period" });
    await waitFor(() =>
      expect(
        within(group).getByRole("radio", { name: "All time" }),
      ).toHaveAttribute("aria-checked", "true"),
    );
    await waitFor(() =>
      expect(requests.figures.at(-1)?.get("period")).toBe("all"),
    );
    expect(router.state.location.search).toMatchObject({ period: "all" });
  });
});

describe("TrackersPage entries", () => {
  test("an entry with no category counts like any other, its picker reading No category", async () => {
    renderTracker("/trackers/tr-pottery", { rows: [ownRow()] });
    const picker = await screen.findByRole("combobox", {
      name: /Market day/,
    });
    expect(picker).toHaveTextContent("No category");
    const row = picker.closest("tr")!;
    expect(row).not.toHaveClass("text-text-muted");
    // Money in that counts: green, as on Expenses.
    expect(within(row).getByText("+€84.00")).toHaveClass("text-success");
  });

  test("a transfer steps back, a categorised entry doesn't", async () => {
    renderTracker("/trackers/tr-pottery", {
      rows: [
        ownRow({
          id: "t-transfer",
          description: "To savings",
          amount: "-200.0000",
          classification: "transfer",
          triage_source: "manual",
        }),
        ownRow({
          id: "t-sale",
          description: "Bowl sale",
          classification: "categorised",
          category_id: "c-sales",
          tracker_id: "tr-pottery",
          triage_source: "manual",
        }),
      ],
    });
    const transfer = await screen.findByRole("combobox", {
      name: /To savings/,
    });
    expect(transfer.closest("tr")).toHaveClass("text-text-muted");
    const sale = screen.getByRole("combobox", { name: /Bowl sale/ });
    expect(sale.closest("tr")).not.toHaveClass("text-text-muted");
    // The tracker's own category, named without the tracker.
    expect(sale).toHaveTextContent("Sales");
  });

  test("a row's picker offers this tracker's categories, transfer and exclude only", async () => {
    const { user } = renderTracker("/trackers/tr-pottery", {
      rows: [ownRow()],
    });
    await user.click(
      await screen.findByRole("combobox", { name: /Market day/ }),
    );
    const options = screen
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(options.some((o) => o.includes("Sales"))).toBe(true);
    expect(options.some((o) => o.includes("Clay"))).toBe(true);
    expect(options.some((o) => o.includes("Food"))).toBe(false);
    expect(options.some((o) => o.includes("Timber"))).toBe(false);
    expect(options.some((o) => o.includes("Internal transfer"))).toBe(true);
    expect(options.some((o) => o.includes("Exclude"))).toBe(true);
  });

  test("an entry from a shared account may move to a household category too, never another tracker's", async () => {
    const { user } = renderTracker("/trackers/tr-pottery", {
      rows: [
        ownRow({
          id: "t-shared",
          account_id: "a-everyday",
          account_name: "Everyday",
          description: "Clay order",
          amount: "-60.0000",
          classification: "categorised",
          category_id: "c-clay",
          tracker_id: "tr-pottery",
          triage_source: "manual",
        }),
      ],
    });
    await user.click(
      await screen.findByRole("combobox", { name: /Clay order/ }),
    );
    const options = screen
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(options.some((o) => o.includes("Food"))).toBe(true);
    expect(options.some((o) => o.includes("Sales"))).toBe(true);
    expect(options.some((o) => o.includes("Clay"))).toBe(true);
    expect(options.some((o) => o.includes("Timber"))).toBe(false);
    expect(options.some((o) => o.includes("Internal transfer"))).toBe(true);
    expect(options.some((o) => o.includes("Exclude"))).toBe(true);
  });

  test("a row never offers to link a recurring bill", async () => {
    server.use(
      http.get("/api/v1/rules/bills", () => HttpResponse.json([BILL])),
    );
    const { user } = renderTracker("/trackers/tr-pottery", {
      rows: [
        ownRow({ description: "Kiln service", amount: "-90.0000" }),
        ownRow({
          id: "t-shared",
          account_id: "a-everyday",
          account_name: "Everyday",
          description: "Clay order",
          amount: "-60.0000",
          classification: "categorised",
          category_id: "c-clay",
          tracker_id: "tr-pottery",
          triage_source: "manual",
        }),
      ],
    });
    for (const description of ["Kiln service", "Clay order"]) {
      await user.click(
        await screen.findByRole("button", {
          name: new RegExp(`More actions for ${description}`),
        }),
      );
      const menu = await screen.findByRole("menu");
      expect(
        within(menu).queryByRole("menuitem", {
          name: "Link to recurring bill",
        }),
      ).not.toBeInTheDocument();
      // Something else is on offer, so the menu really was read.
      expect(within(menu).getAllByRole("menuitem").length).toBeGreaterThan(0);
      await user.keyboard("{Escape}");
    }
  });

  test("the category filter lists the tracker's categories and rides in the URL", async () => {
    const { router, user } = renderTracker("/trackers/tr-pottery", {
      rows: [ownRow()],
    });
    const filter = await screen.findByRole("combobox", { name: "Category" });
    const labels = within(filter)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(labels).toEqual(["All categories", "🏺 Sales", "🧱 Clay"]);
    await user.selectOptions(filter, "c-clay");
    await waitFor(() =>
      expect(requests.txns.at(-1)?.get("category_id")).toBe("c-clay"),
    );
    expect(router.state.location.search).toMatchObject({ category: "c-clay" });
  });

  test("filters that match nothing say so and clear in one press", async () => {
    const { user } = renderTracker("/trackers/tr-pottery?category=c-clay");
    expect(await screen.findByText("No entries match")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(requests.txns.at(-1)?.has("category_id")).toBe(false),
    );
  });
});

describe("TrackersPage add transaction", () => {
  test.each([
    ["out", "-60.00"],
    ["in", "60.00"],
  ] as const)(
    "a money-%s tracker offers no direction and adds its own side",
    async (kind, signed) => {
      const posted: { amount?: string }[] = [];
      server.use(
        http.post("/api/v1/transactions", async ({ request }) => {
          posted.push((await request.json()) as { amount?: string });
          return HttpResponse.json(ownRow({ id: "t-new", source: "manual" }), {
            status: 201,
          });
        }),
      );
      const { user } = renderTracker("/trackers/tr-pottery", {
        trackers: [tracker({ kind })],
        rows: [ownRow()],
      });
      await user.click(
        await screen.findByRole("button", { name: "Add transaction" }),
      );
      const dialog = await screen.findByRole("dialog");
      expect(
        within(dialog).queryByRole("group", { name: "Direction" }),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByRole("button", { name: "Money in" }),
      ).not.toBeInTheDocument();
      await user.type(
        within(dialog).getByRole("textbox", { name: /Description/ }),
        "Kiln repair",
      );
      await user.type(
        within(dialog).getByRole("textbox", { name: /Amount/ }),
        "60",
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Add transaction" }),
      );
      await waitFor(() => expect(posted).toHaveLength(1));
      expect(Number(posted[0]?.amount)).toBe(Number(signed));
    },
  );

  test("a tracker counting both ways keeps the direction choice", async () => {
    const { user } = renderTracker("/trackers/tr-pottery", {
      rows: [ownRow()],
    });
    await user.click(
      await screen.findByRole("button", { name: "Add transaction" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("group", { name: "Direction" }),
    ).toBeInTheDocument();
  });

  test("off its own accounts a category is required; on them it can wait", async () => {
    const posted: unknown[] = [];
    server.use(
      http.post("/api/v1/transactions", async ({ request }) => {
        const body = await request.json();
        posted.push(body);
        return HttpResponse.json(
          ownRow({ id: "t-new", source: "manual", description: "Kiln repair" }),
          { status: 201 },
        );
      }),
    );
    const { user } = renderTracker("/trackers/tr-pottery", {
      rows: [ownRow()],
    });
    await user.click(
      await screen.findByRole("button", { name: "Add transaction" }),
    );
    const dialog = await screen.findByRole("dialog");
    const account = within(dialog).getByRole("combobox", { name: "Account" });
    // The tracker's own accounts first, then the others Expenses shows; never another
    // tracker's.
    const groups = within(account).getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("label"))).toEqual([
      "Pottery stall's accounts",
      "Other accounts",
    ]);
    expect(within(account).queryByText(/Cabin fund/)).not.toBeInTheDocument();
    expect(account).toHaveValue("a-pottery");
    const category = within(dialog).getByRole("combobox", { name: "Category" });
    expect(
      within(category)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Categorise later", "🏺 Sales", "🧱 Clay"]);

    await user.selectOptions(account, "a-everyday");
    expect(
      within(category)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose…", "🏺 Sales", "🧱 Clay"]);
    await user.type(
      within(dialog).getByRole("textbox", { name: /Description/ }),
      "Kiln repair",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: /Amount/ }),
      "60",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add transaction" }),
    );
    expect(
      await within(dialog).findByText(
        "Choose a category, so it joins Pottery stall.",
      ),
    ).toBeInTheDocument();
    expect(posted).toEqual([]);

    await user.selectOptions(account, "a-pottery");
    await user.click(
      within(dialog).getByRole("button", { name: "Add transaction" }),
    );
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      account_id: "a-pottery",
      category_id: null,
      tracker_id: "tr-pottery",
      description: "Kiln repair",
    });
  });
});

describe("TrackersPage states", () => {
  test("an archived tracker says so, with no list and no Add transaction", async () => {
    renderTracker("/trackers/tr-old", {
      trackers: [
        tracker(),
        tracker({
          id: "tr-old",
          name: "Old stall",
          archived_at: "2025-01-01T00:00:00Z",
        }),
      ],
    });
    expect(
      await screen.findByRole("heading", { name: "Old stall is archived" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to Trackers in Admin" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add transaction" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  test("with no active tracker the page says how to add one", async () => {
    renderTracker("/trackers", { trackers: [] });
    expect(
      await screen.findByRole("heading", { name: "No trackers yet" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add a tracker" })).toHaveAttribute(
      "href",
      expect.stringContaining("/admin/trackers"),
    );
  });

  test("no id opens the tracker last looked at", async () => {
    localStorage.setItem("finpanel.lastTracker", "tr-cabin");
    const { router } = renderTracker("/trackers", {
      trackers: [
        tracker(),
        tracker({ id: "tr-cabin", name: "Cabin build", sort_order: 1 }),
      ],
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/trackers/tr-cabin"),
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Cabin build" }),
    ).toBeInTheDocument();
  });

  test("a tracker with nothing in it yet names its accounts and offers to add", async () => {
    renderTracker("/trackers/tr-pottery", {
      figures: (period) =>
        figures({
          period,
          years: [],
          first_month: null,
          series: [],
          money_in: "0.0000",
          money_out: "0.0000",
          result: "0.0000",
        }),
    });
    expect(
      await screen.findByRole("heading", {
        name: "Nothing in Pottery stall yet",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Entries on Pottery account show here/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add transaction" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });

  test("a tracker with neither categories nor accounts points to Admin", async () => {
    renderTracker("/trackers/tr-pottery", {
      trackers: [tracker({ category_count: 0, account_ids: [] })],
      figures: (period) =>
        figures({ period, years: [], first_month: null, series: [] }),
    });
    expect(
      await screen.findByText(
        "Give Pottery stall categories or an account of its own to start.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Set it up in Admin" }),
    ).toBeInTheDocument();
  });

  test("a failed first load says why and keeps the Edit link", async () => {
    renderTracker("/trackers/tr-pottery", { failFigures: true });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Edit Pottery stall in Admin" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });
});

describe("TrackersPage pending entries", () => {
  const PENDING_HELP = /The bank is still processing this/;

  test("the newest entry, pending, takes focus on load without opening its tooltip", async () => {
    // A fresh page: no key pressed since (an earlier test's keys would count otherwise).
    fireEvent.mouseDown(document.body);
    renderTracker("/trackers/tr-pottery", {
      rows: [
        ownRow({ id: "p1", description: "Card sale", status: "pending" }),
        ownRow({ id: "b1" }),
      ],
    });
    const grid = await screen.findByRole("grid");
    await waitFor(() =>
      expect(grid.contains(document.activeElement)).toBe(true),
    );
    expect(document.activeElement).toHaveAccessibleDescription(PENDING_HELP);
    expect(
      screen.queryByText(PENDING_HELP, {
        selector: "span[aria-hidden='true']",
      }),
    ).not.toBeInTheDocument();
  });
});
