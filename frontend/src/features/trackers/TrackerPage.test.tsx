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
import type { Category } from "@/features/categories/useCategories";
import type { Tracker, TrackerFigures } from "./api";

type Setup = {
  trackers?: Tracker[];
  figures?: (period: string) => TrackerFigures;
  rows?: Txn[];
  accounts?: unknown[];
  /** The figures answer 500. */
  failFigures?: boolean;
  /** How long the figures take to answer, by period (ms; none by default). */
  figuresDelay?: (period: string) => number;
  /** The trackers' categories `include_trackers` adds (Pottery stall's by default). */
  trackerCategories?: Category[];
};

/** Every request the page made to the figures and the tracker's list, by query string. */
let requests: { figures: URLSearchParams[]; txns: URLSearchParams[] };

function renderTracker(url: string, s: Setup = {}) {
  requests = { figures: [], txns: [] };
  server.use(
    http.get("/api/v1/trackers", () =>
      HttpResponse.json(s.trackers ?? [tracker()]),
    ),
    http.get("/api/v1/trackers/:id/figures", async ({ request }) => {
      const q = new URL(request.url).searchParams;
      requests.figures.push(q);
      const wait = s.figuresDelay?.(q.get("period") ?? "all");
      if (wait) await new Promise((r) => setTimeout(r, wait));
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
          ? [...CATEGORIES, ...(s.trackerCategories ?? TRACKER_CATEGORIES)]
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

  test("choosing a period keeps the page where it was scrolled", async () => {
    const { router, user } = renderTracker("/trackers/tr-pottery");
    const group = await screen.findByRole("radiogroup", { name: "Period" });
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      await user.click(within(group).getByRole("radio", { name: "2025" }));
      await waitFor(() =>
        expect(router.state.location.href).toContain("period=2025"),
      );
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      scrollTo.mockRestore();
    }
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
    // Its own accounts' entries with no category, right after All categories.
    expect(labels).toEqual([
      "All categories",
      "No category",
      "🏺 Sales",
      "🧱 Clay",
    ]);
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

describe("TrackersPage followed by its total", () => {
  const kiln: Category = {
    ...TRACKER_CATEGORIES[1]!,
    id: "c-kiln",
    name: "Kiln",
    emoji: "🔥",
    archived_at: "2026-01-01T00:00:00Z",
  };
  const CATS = [...TRACKER_CATEGORIES, kiln];
  const total = (o: Partial<Tracker> = {}) =>
    tracker({ kind: "out", follow_by: "total", ...o });
  const totalFigures = (o: Partial<TrackerFigures> = {}) =>
    figures({
      kind: "out",
      follow_by: "total",
      spent: "1000.0000",
      money_in: undefined,
      money_out: undefined,
      result: undefined,
      years: [2025],
      by_category: [
        {
          category_id: "c-clay",
          side: "out",
          amount: "600.0000",
          other_currency: 0,
        },
        {
          category_id: "c-kiln",
          side: "out",
          amount: "300.0000",
          other_currency: 0,
        },
        {
          category_id: null,
          side: "out",
          amount: "100.0000",
          other_currency: 0,
        },
      ],
      ...o,
    });
  const setup = (url = "/trackers/tr-pottery", s: Setup = {}) =>
    renderTracker(url, {
      trackers: [total()],
      figures: () => totalFigures(),
      trackerCategories: CATS,
      ...s,
    });

  test("no period: one card, Total so far, its lines by category with amount and share", async () => {
    setup();
    expect(
      await screen.findByRole("heading", { level: 2, name: "Total so far" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Period" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "All time" })).toBeNull();
    expect(screen.queryByText(/^Since /)).toBeNull();
    expect(
      within(screen.getByTestId("tracker-figures")).getByText("€1,000.00"),
    ).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "By category" });
    expect(
      within(group).getByRole("heading", { level: 3, name: "By category" }),
    ).toBeInTheDocument();
    const links = within(group).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("aria-label"))).toEqual([
      "Clay: €600.00, 60% of spending, show its entries",
      "Kiln (archived): €300.00, 30% of spending, show its entries",
      "No category: €100.00, 10% of spending, show its entries",
    ]);
    expect(links[0]).toHaveTextContent(/Clay.*€600\.00.*60%/);
    expect(links[0]).toHaveAttribute(
      "href",
      expect.stringContaining("category=c-clay"),
    );
    expect(links[2]).toHaveAttribute(
      "href",
      expect.stringContaining("category=none"),
    );
    // One side: no side headings.
    expect(within(group).queryByRole("heading", { level: 4 })).toBeNull();
  });

  test("asks for all time even with a year in the URL, drops it, and keeps the stored period", async () => {
    localStorage.setItem("finpanel.trackerPeriod.tr-pottery", "2024");
    const { router } = setup("/trackers/tr-pottery?period=2025");
    await screen.findByRole("group", { name: "By category" });
    await waitFor(() =>
      expect(router.state.location.href).not.toContain("period"),
    );
    expect(requests.figures.map((q) => q.get("period"))).not.toContain("2025");
    expect(requests.figures.every((q) => q.get("period") === "all")).toBe(true);
    expect(requests.txns.at(-1)?.get("period")).toBe("all");
    expect(localStorage.getItem("finpanel.trackerPeriod.tr-pottery")).toBe(
      "2024",
    );
  });

  test("a line filters the entries, keeps focus and says so; pressed again it shows everything", async () => {
    const { router, user } = setup();
    const clay = await screen.findByRole("link", { name: /^Clay:/ });
    await user.click(clay);
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        category: "c-clay",
      }),
    );
    await waitFor(() =>
      expect(requests.txns.at(-1)?.get("category_id")).toBe("c-clay"),
    );
    const active = screen.getByRole("link", { name: /^Clay:/ });
    expect(active).toHaveAttribute("aria-current", "true");
    expect(active).toHaveAttribute(
      "aria-label",
      "Clay: €600.00, 60% of spending, showing its entries. Show all entries",
    );
    expect(active.getAttribute("href")).not.toContain("category");
    expect(active).toHaveFocus();
    expect(
      screen.getByText("Showing the entries in Clay", {
        selector: "[role=status]",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Kiln/ })).not.toHaveAttribute(
      "aria-current",
    );
    await user.click(active);
    await waitFor(() =>
      expect(router.state.location.href).not.toContain("category"),
    );
    expect(screen.getByRole("link", { name: /^Clay:/ })).toHaveFocus();
    expect(
      screen.getByText("Showing all entries", { selector: "[role=status]" }),
    ).toBeInTheDocument();
  });

  test("the URL's category marks its line, No category too", async () => {
    setup("/trackers/tr-pottery?category=none");
    const line = await screen.findByRole("link", { name: /^No category:/ });
    expect(line).toHaveAttribute("aria-current", "true");
    // Its entries: the no_category filter, never a category id of "none".
    await waitFor(() =>
      expect(requests.txns.at(-1)?.get("no_category")).toBe("true"),
    );
    expect(requests.txns.some((q) => q.has("category_id"))).toBe(false);
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveValue(
      "none",
    );
  });

  test("the list scrolls into view only when it starts below the window", async () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    const rect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue({ top: 200 } as DOMRect);
    try {
      const { user } = setup();
      await user.click(await screen.findByRole("link", { name: /^Clay:/ }));
      expect(scroll).not.toHaveBeenCalled();
      rect.mockReturnValue({ top: window.innerHeight + 40 } as DOMRect);
      await user.click(screen.getByRole("link", { name: /^Kiln/ }));
      expect(scroll).toHaveBeenCalledWith(
        expect.objectContaining({ block: "start" }),
      );
    } finally {
      rect.mockRestore();
      Element.prototype.scrollIntoView = original;
    }
  });

  test("pressing a line, choosing a category, or dropping a year from the URL, keeps the page where it was scrolled", async () => {
    const { router, user } = setup();
    const clay = await screen.findByRole("link", { name: /^Clay:/ });
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      await user.click(clay);
      await waitFor(() =>
        expect(router.state.location.href).toContain("category=c-clay"),
      );
      await user.click(screen.getByRole("link", { name: /^Clay:/ }));
      await waitFor(() =>
        expect(router.state.location.href).not.toContain("category"),
      );
      // The toolbar's Category filter, as the line did.
      const filter = screen.getByRole("combobox", { name: "Category" });
      await within(filter).findByRole("option", { name: /Clay/ });
      await user.selectOptions(filter, "c-clay");
      await waitFor(() =>
        expect(router.state.location.href).toContain("category=c-clay"),
      );
      await user.selectOptions(filter, "");
      await waitFor(() =>
        expect(router.state.location.href).not.toContain("category"),
      );
      // A year linked to later: the page drops it, and stays put doing so.
      await router.navigate({
        to: "/trackers/{-$tab}",
        params: { tab: "tr-pottery" },
        search: { period: 2025 },
        resetScroll: false,
      });
      await waitFor(() =>
        expect(router.state.location.href).not.toContain("period"),
      );
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      scrollTo.mockRestore();
    }
  });

  test("a tracker counting both ways lists In then Out, each under its heading", async () => {
    setup("/trackers/tr-pottery", {
      trackers: [total({ kind: "both" })],
      figures: () =>
        totalFigures({
          kind: "both",
          spent: undefined,
          money_in: "400.0000",
          money_out: "900.0000",
          result: "-500.0000",
          by_category: [
            {
              category_id: "c-sales",
              side: "in",
              amount: "400.0000",
              other_currency: 0,
            },
            {
              category_id: "c-clay",
              side: "out",
              amount: "600.0000",
              other_currency: 0,
            },
            {
              category_id: "c-kiln",
              side: "out",
              amount: "300.0000",
              other_currency: 0,
            },
          ],
        }),
    });
    const income = await screen.findByRole("list", { name: "In" });
    const spending = screen.getByRole("list", { name: "Out" });
    expect(
      within(income)
        .getAllByRole("link")
        .map((l) => l.getAttribute("aria-label")),
    ).toEqual(["Sales: €400.00, 100% of income, show its entries"]);
    expect(within(spending).getAllByRole("link")).toHaveLength(2);
    expect(
      income.compareDocumentPosition(spending) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("Hide amounts hides the amounts and keeps the shares", async () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    setup();
    const clay = await screen.findByRole("link", {
      name: "Clay: hidden, 60% of spending, show its entries",
    });
    expect(within(clay).getByText("60%")).toBeVisible();
    expect(within(clay).getByText("€600.00")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  test("a tracker whose only entries have no date shows its figures", async () => {
    setup("/trackers/tr-pottery", {
      figures: () =>
        totalFigures({
          years: [],
          first_month: null,
          series: [],
          undated: 1,
          spent: "50.0000",
          by_category: [
            {
              category_id: "c-clay",
              side: "out",
              amount: "50.0000",
              other_currency: 0,
            },
          ],
        }),
    });
    expect(
      await screen.findByRole("link", { name: /^Clay: €50\.00, 100%/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nothing in Pottery stall yet")).toBeNull();
    // Nothing about dates on this page: every entry is in every figure.
    expect(screen.queryByText(/without a date/)).toBeNull();
  });

  test("entries that add up to nothing say nothing is categorised yet", async () => {
    setup("/trackers/tr-pottery", {
      figures: () => totalFigures({ spent: "0.0000", by_category: [] }),
    });
    const group = await screen.findByRole("group", { name: "By category" });
    expect(group).toHaveTextContent("Nothing categorised yet");
  });

  test("an entry added with the date emptied goes without one, says so, and its row takes focus", async () => {
    const rows = [ownRow({ id: "b1", tracker_id: "tr-pottery" })];
    const posted: Record<string, unknown>[] = [];
    server.use(
      http.post("/api/v1/transactions", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        posted.push(body);
        const added = ownRow({
          id: "m-new",
          source: "manual",
          description: "Roof tiles",
          amount: "-60.0000",
          date_known: false,
          tracker_id: "tr-pottery",
        });
        // Listed last, under No date.
        rows.push(added);
        return HttpResponse.json(added, { status: 201 });
      }),
    );
    const { user } = setup("/trackers/tr-pottery", { rows });
    await user.click(
      await screen.findByRole("button", { name: "Add transaction" }),
    );
    const dialog = await screen.findByRole("dialog");
    const date = within(dialog).getByLabelText("Date");
    expect(date).toHaveAccessibleDescription(
      "Leave it empty if the day doesn't matter.",
    );
    fireEvent.change(date, { target: { value: "" } });
    await user.type(
      within(dialog).getByRole("textbox", { name: /Description/ }),
      "Roof tiles",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: /Amount/ }),
      "60",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Add transaction" }),
    );
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      effective_date: null,
      tracker_id: "tr-pottery",
    });
    expect(
      await screen.findByText("Added “Roof tiles” with no date"),
    ).toBeInTheDocument();
    const grid = screen.getByRole("grid");
    await waitFor(() =>
      expect(
        within(grid).getByRole("row", { name: /Roof tiles/ }),
      ).toContainElement(document.activeElement as HTMLElement),
    );
  });
});

describe("TrackersPage over time, with entries without a date", () => {
  test("All time notes them first, in the total but not the chart", async () => {
    renderTracker("/trackers/tr-pottery", {
      trackers: [tracker({ kind: "out" })],
      figures: (period) =>
        figures({
          period,
          kind: "out",
          spent: "311.5400",
          money_in: undefined,
          money_out: undefined,
          result: undefined,
          undated: 3,
          pending_total: "42.0000",
        }),
    });
    const note = await screen.findByText(
      "3 entries without a date are in the total, not the chart",
    );
    expect(note.parentElement!.firstElementChild).toBe(note);
  });

  test("a tracker counting both ways says totals", async () => {
    renderTracker("/trackers/tr-pottery", {
      figures: (period) => figures({ period, undated: 1 }),
    });
    expect(
      await screen.findByText(
        "1 entry without a date is in the totals, not the chart",
      ),
    ).toBeInTheDocument();
  });

  test("a year says nothing of them", async () => {
    renderTracker("/trackers/tr-pottery?period=2025", {
      figures: (period) => figures({ period, undated: 3 }),
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: /2025/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/without a date/)).toBeNull();
  });

  test("when none has a date, a stale year falls back to All time without saying it has nothing", async () => {
    localStorage.setItem("finpanel.trackerPeriod.tr-pottery", "2024");
    renderTracker("/trackers/tr-pottery", {
      // A year holds none of them; All time takes a moment to answer.
      figuresDelay: (period) => (period === "all" ? 80 : 0),
      figures: (period) =>
        figures({
          period,
          years: [],
          first_month: null,
          series: [],
          undated: period === "all" ? 2 : 0,
        }),
    });
    await waitFor(() =>
      expect(requests.figures.map((q) => q.get("period"))).toContain("all"),
    );
    expect(screen.queryByText("Nothing in Pottery stall yet")).toBeNull();
    expect(
      await screen.findByText(
        "None of its entries has a date, so there's nothing to chart.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nothing in Pottery stall yet")).toBeNull();
  });

  test("when none has a date: no period, and the chart says why it is empty", async () => {
    renderTracker("/trackers/tr-pottery", {
      figures: (period) =>
        figures({
          period,
          years: [],
          first_month: null,
          series: [],
          undated: 2,
        }),
    });
    expect(
      await screen.findByText(
        "None of its entries has a date, so there's nothing to chart.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Period" })).toBeNull();
    expect(screen.queryByText("Nothing in Pottery stall yet")).toBeNull();
    expect(
      screen.getByText(
        "2 entries without a date are in the totals, not the chart",
      ),
    ).toBeInTheDocument();
  });
});
