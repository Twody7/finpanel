import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { summary, year } from "@/features/expenses/fixtures";
import { HomePage } from "./HomePage";
import { TestProviders } from "@/test/providers";
import { currentFixture, everydayFixture } from "@/features/plan/fixtures";
import {
  coinLine,
  lineFixture,
  overviewFixture,
} from "@/features/investments/fixtures";
import { netWorthFixture } from "@/features/networth/fixtures";
import { tracker } from "@/features/trackers/fixtures";
import { delay } from "msw";
import { server, http, HttpResponse } from "@/test/server";

const DAY = 24 * 3600 * 1000;

const household = (setup_progress: Record<string, string>) =>
  http.get("/api/v1/household", () =>
    HttpResponse.json({
      id: "h",
      name: "My household",
      base_currency: "EUR",
      locale: "en-GB",
      number_format: "auto",
      setup_completed: true,
      setup_progress,
    }),
  );

const base = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Mock ASPSP",
  display_name: "Current account",
  provider_name: null,
  product: null,
  iban_tail: "4821",
  currency: "EUR",
  manual_kind: null,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: new Date().toISOString(),
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 12,
  balance: {
    amount: "2480.1500",
    currency: "EUR",
    balance_type: "CLBD",
    reference_date: "2026-09-14",
    source: "provider",
    captured_at: new Date().toISOString(),
  },
};
const account = (over: Record<string, unknown> = {}) => ({ ...base, ...over });
const connection = (over: Record<string, unknown>) => ({
  id: "c1",
  aspsp_name: "Mock ASPSP",
  aspsp_country: "PT",
  status: "active",
  valid_until: new Date(Date.now() + 90 * DAY).toISOString(),
  authorized_at: "2026-09-14T10:00:00Z",
  account_count: 1,
  last_error: null,
  ...over,
});

function show(
  accounts: unknown[] = [account()],
  connections: unknown[] = [],
  progress: Record<string, string> = {},
) {
  server.use(
    household(progress),
    http.get("/api/v1/accounts", () => HttpResponse.json(accounts)),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json(connections),
    ),
  );
  return render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
}

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

test("is the Dashboard, with an h1 and no <main> of its own (Layout owns the landmark)", async () => {
  const { container } = show();
  expect(
    screen.getByRole("heading", { level: 1, name: "Dashboard" }),
  ).toBeInTheDocument();
  expect(container.querySelector("main")).toBeNull();
});

test("an account that stopped syncing shows above the figures, with a way to fix it", async () => {
  show([
    account({
      display_name: "CGD",
      last_sync_status: "error",
      last_sync_error: "boom",
      last_synced_at: new Date(Date.now() - 3 * DAY).toISOString(),
    }),
  ]);
  const fix = await screen.findByRole("link", {
    name: /fix: cgd hasn't synced since/i,
  });
  expect(fix).toHaveAttribute("href", "/admin/accounts");
  // Critical: it clears when fixed, not when waved away.
  expect(
    screen.queryByRole("button", { name: /dismiss/i }),
  ).not.toBeInTheDocument();
  // Above the KPI band: a broken figure is read with its warning, not after it.
  const totals = await screen.findByTestId("currency-totals");
  expect(
    fix.compareDocumentPosition(totals) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("lost bank access shows on the Dashboard", async () => {
  show(
    [account()],
    [
      connection({
        status: "expired",
        valid_until: new Date(Date.now() - 3 * DAY).toISOString(),
      }),
    ],
  );
  expect(
    await screen.findByText("Access to Mock ASPSP has expired"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: /fix: access to mock aspsp/i }),
  ).toBeInTheDocument();
});

test("warnings and setup reminders stay in the bell, not on the Dashboard", async () => {
  show(
    [account()],
    [connection({ valid_until: new Date(Date.now() + 6 * DAY).toISOString() })],
    { household: "done", integrations: "skipped" },
  );
  // Settled: the money cards render only once their queries have.
  await screen.findByTestId("currency-totals");
  expect(screen.queryByText(/expires in 6 days/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/finish setting up/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /^fix/i })).not.toBeInTheDocument();
});

test("a household with no accounts sees what is missing and where to fix it, and no figures", async () => {
  show([]);
  expect(await screen.findByText(/no accounts yet/i)).toBeInTheDocument();
  expect(screen.queryByText(/welcome to finpanel/i)).not.toBeInTheDocument();
  // Its way to Accounts is a real link, in the primary button's look.
  const go = screen.getByRole("link", { name: "Go to Accounts" });
  expect(go).toHaveAttribute("href", "/admin/accounts");
  expect(go).toHaveClass("bg-primary");
  expect(screen.queryByTestId("currency-totals")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Sync all bank accounts" }),
  ).not.toBeInTheDocument();
});

test("net is green above zero and red below; spent stays neutral", async () => {
  server.use(
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(
        summary({
          booked: 4,
          spent: "1300.0000",
          income: "1000.0000",
          net: "-300.0000",
        }),
      ),
    ),
  );
  show();
  const net = await screen.findByText("−€300.00");
  expect(net.closest(".text-danger")).not.toBeNull();
  const spent = screen.getByText("€1,300.00");
  expect(spent.closest(".text-danger, .text-success")).toBeNull();
});

test("a negative cash total is red, its minus sign kept", async () => {
  show([account({ balance: { ...base.balance, amount: "-120.5000" } })]);
  const totals = await screen.findByTestId("currency-totals");
  const figure = within(totals).getByText("−€120.50");
  expect(figure.closest(".text-danger")).not.toBeNull();
});

test("Hide amounts blurs the totals", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  show();
  const totals = await screen.findByTestId("currency-totals");
  // Screen readers hear "hidden"; the figure itself is aria-hidden.
  expect(within(totals).getByText("hidden")).toBeInTheDocument();
  expect(within(totals).getByText("€2,480.15")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
});

test("uncategorised entries link to the month with a plain note", async () => {
  server.use(
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: 5, unsorted: 3 })),
    ),
  );
  show();
  expect(
    await screen.findByRole("link", {
      name: "3 entries to categorise · figures may change",
    }),
  ).toBeInTheDocument();
});

test("the chart's table gives spent, income and net per month", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 8, 15) });
  const y = year();
  y.months[7] = {
    ...y.months[7]!,
    source: "live",
    spent: "1200.0000",
    income: "1000.0000",
    net: "-200.0000",
  };
  server.use(
    http.get("/api/v1/expenses/year", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("year") === "2026"
          ? y
          : year({ year: 2025, months: [] }),
      ),
    ),
  );
  show();
  const table = await screen.findByRole("table", {
    name: "Spending and income: last 12 months",
  });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Month", "Spent", "Income", "Net"]);
  const august = within(table).getByRole("row", { name: /august 2026/i });
  expect(within(august).getByText("€1,200.00")).toBeInTheDocument();
  expect(within(august).getByText("€1,000.00")).toBeInTheDocument();
  expect(within(august).getByText("−€200.00")).toBeInTheDocument();
  // The running month says so.
  expect(
    within(table).getByRole("rowheader", { name: "September 2026 so far" }),
  ).toBeInTheDocument();
});

test("the page's month reads in English for a pt-PT household, not Portuguese", async () => {
  // The UI is English-only; a long month name is vocabulary and must follow the UI
  // language, not the household's locale. Before the fix this rendered "setembro de 2026".
  //
  // useLocale() falls back to "en-GB" before the household query settles, which is itself
  // English — so a naive findByText("September 2026") would pass on the very first,
  // pre-fetch render even with the bug still present. Waiting on the household query's own
  // "success" status makes sure the assertion runs against the settled, locale-driven render.
  // Pin the clock: the header shows the current month, and this test names one.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 8, 15) });
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "pt-PT",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
      }),
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <TestProviders queryClient={queryClient}>
      <HomePage />
    </TestProviders>,
  );
  await waitFor(() =>
    expect(queryClient.getQueryState(["household"])?.status).toBe("success"),
  );
  expect((await screen.findAllByText("September 2026")).length).toBeGreaterThan(
    0,
  );
  expect(screen.queryByText(/setembro/i)).not.toBeInTheDocument();
});

describe("spending over the last 12 months", () => {
  beforeEach(() =>
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 8, 15) }),
  );

  // October 2025 to September 2026: Rent in November, Food all through, January imported.
  function serveYears() {
    const thisYear = year();
    thisYear.months[0] = {
      ...thisYear.months[0]!,
      source: "imported",
      spent: "50.0000",
      net: "-50.0000",
      categories: [{ category_id: "c-food", total: "-50.0000" }],
    };
    thisYear.months[7] = {
      ...thisYear.months[7]!,
      source: "live",
      spent: "300.0000",
      income: "2950.0000",
      net: "2650.0000",
      categories: [
        { category_id: "c-food", total: "-300.0000" },
        { category_id: "c-salary", total: "2950.0000" },
      ],
    };
    const lastYear = year({
      year: 2025,
      months: year().months.map((m) => ({
        ...m,
        month: m.month.replace("2026", "2025"),
      })),
    });
    lastYear.months[10] = {
      ...lastYear.months[10]!,
      source: "live",
      spent: "900.0000",
      net: "-900.0000",
      categories: [{ category_id: "c-rent", total: "-900.0000" }],
    };
    // Outside the window: never shown, never ranked.
    lastYear.months[2] = {
      ...lastYear.months[2]!,
      source: "live",
      spent: "5000.0000",
      categories: [{ category_id: "c-health", total: "-5000.0000" }],
    };
    server.use(
      http.get("/api/v1/expenses/year", ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.get("year") === "2026"
            ? thisYear
            : lastYear,
        ),
      ),
    );
  }

  const trendCard = async () =>
    (
      await screen.findByRole("heading", {
        name: "Spending and income: last 12 months",
      })
    ).closest("section")!;

  test("spent, income and net each show last month's figure beneath", async () => {
    serveYears();
    server.use(
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(
          summary({
            booked: 3,
            spent: "120.0000",
            income: "0.0000",
            net: "-120.0000",
          }),
        ),
      ),
    );
    show();
    const band = await screen.findByRole("region", { name: /This month/ });
    // August (the month before 15 September): spent 300, income 2950, net +2650.
    await waitFor(() =>
      expect(within(band).getByText(/€300\.00/)).toBeInTheDocument(),
    );
    expect(within(band).getByText(/€2,950\.00/)).toBeInTheDocument();
    expect(within(band).getByText(/\+€2,650\.00/)).toBeInTheDocument();
    expect(within(band).getAllByText(/^August:/)).toHaveLength(3);
  });

  test("See overview opens the current month", async () => {
    serveYears();
    show();
    const card = await trendCard();
    expect(
      within(card).getByRole("link", { name: "See overview" }),
    ).toHaveAttribute("href", "/expenses/overview?month=2026-09");
  });

  test("the trend switches to spending by category, keeps the income line, and remembers the choice", async () => {
    serveYears();
    const user = userEvent.setup();
    const { unmount } = show();
    const card = await trendCard();
    const total = within(card).getByRole("button", { name: "Total" });
    const byCategory = within(card).getByRole("button", {
      name: "By category",
    });
    expect(total).toHaveAttribute("aria-pressed", "true");
    expect(byCategory).toHaveAttribute("aria-pressed", "false");

    await user.click(byCategory);
    expect(byCategory).toHaveAttribute("aria-pressed", "true");
    const chart = within(card).getByRole("img", {
      name: "Monthly spending by category",
    });
    // Twelve rolling months, the running one marked; the legend names the top categories.
    expect(within(chart).getByText("Oct")).toBeInTheDocument();
    expect(within(chart).getByText("so far")).toBeInTheDocument();
    const legend = within(card).getByRole("list");
    expect(within(legend).getByText("Food")).toBeInTheDocument();
    expect(within(legend).getByText("Rent")).toBeInTheDocument();
    expect(within(legend).queryByText("Health")).toBeNull();
    expect(within(legend).getByText("Income")).toBeInTheDocument();
    expect(within(legend).getByText("Imported")).toBeInTheDocument();
    expect(within(chart).getAllByTestId("income-line").length).toBeGreaterThan(
      0,
    );
    expect(localStorage.getItem("finpanel.trendView")).toBe("category");

    unmount();
    show();
    const again = await trendCard();
    expect(
      within(again).getByRole("button", { name: "By category" }),
    ).toHaveAttribute("aria-pressed", "true");
    // The same figures stay readable for screen readers in either view.
    expect(
      within(again).getByRole("table", {
        name: "Spending and income: last 12 months",
      }),
    ).toBeInTheDocument();
  });

  test("a full-width card gives each category's spending over the calendar year, a year at a time", async () => {
    serveYears();
    const user = userEvent.setup();
    show();
    const table = await screen.findByRole("table", {
      name: "Spending by category",
    });
    const heads = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    // One calendar year: January to December, its number in the header, not the columns.
    expect(heads.slice(0, 3)).toEqual(["Category", "JanImported", "Feb"]);
    expect(heads.at(-1)).toBe("Dec");
    expect(screen.getByText("2026")).toBeInTheDocument();
    const food = within(table).getByRole("row", { name: /Food/ });
    expect(within(food).getByText("€300.00")).toBeInTheDocument();
    // Last year's months stay out of this year's table.
    expect(within(table).queryByRole("row", { name: /Rent/ })).toBeNull();
    expect(within(table).queryByRole("row", { name: /Salary/ })).toBeNull();
    // No year after the running one; the one before is a click away.
    expect(screen.getByRole("button", { name: "Next year" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Previous year" }));
    expect(await screen.findByText("2025")).toBeInTheDocument();
    const before = await screen.findByRole("table", {
      name: "Spending by category",
    });
    await waitFor(() =>
      expect(
        within(before).getByRole("row", { name: /Rent/ }),
      ).toBeInTheDocument(),
    );
    expect(
      within(before).getByRole("row", { name: /Health/ }),
    ).toBeInTheDocument();
  });

  test("with nothing categorised the category card stays out of the way", async () => {
    show();
    await trendCard();
    expect(
      screen.queryByRole("heading", {
        name: "Spending by category: last 12 months",
      }),
    ).toBeNull();
  });

  test("Hide amounts blurs the category chart's axis and hover text, and the table", async () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    localStorage.setItem("finpanel.trendView", "category");
    serveYears();
    show();
    const card = await trendCard();
    const chart = within(card).getByRole("img", {
      name: "Monthly spending by category",
    });
    // The axis is the Total view's: whole units beside the plot, blurred while hidden.
    expect(within(card).getByText("€3,000")).toHaveClass("blur-[0.4em]");
    const tips = [...chart.querySelectorAll("rect > title")].map(
      (t) => t.textContent,
    );
    expect(tips).toContain("August 2026: hidden\nIncome: hidden");
    expect(tips.join(" ")).not.toMatch(/€/);
    const table = screen.getByRole("table", {
      name: "Spending by category",
    });
    expect(within(table).getAllByText("€300.00")[0]).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });
});

describe("the everyday money figure", () => {
  const everyday = (over: Parameters<typeof everydayFixture>[0] = {}) =>
    server.use(
      http.get("/api/v1/plan/everyday", () =>
        HttpResponse.json(everydayFixture(over)),
      ),
    );
  const planOff = () =>
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          { key: "navigation.enabled_pages", value: ["expenses"] },
        ]),
      ),
    );
  const band = () => screen.findByRole("region", { name: "Money now" });
  /** The money cards' <dt> labels named "Everyday money" (a <dt> takes no name from its text). */
  const terms = (b: HTMLElement) =>
    within(b)
      .queryAllByRole("term")
      .filter((t) => t.textContent === "Everyday money");
  /** The figure's cell: the <div> holding its <dt> label and <dd> value and note. */
  const cell = async () => {
    const b = await band();
    await waitFor(() => expect(terms(b)).toHaveLength(1));
    return terms(b)[0]!.parentElement!;
  };
  const value = (figure: HTMLElement) =>
    within(figure).getAllByRole("definition")[0];
  const note = (figure: HTMLElement) =>
    within(figure).getAllByRole("definition")[1];

  test("is its own figure: the plain everyday total, no buffer taken off", async () => {
    // An invented buffer above zero: Home must not subtract it.
    everyday({
      total: "1000.0000",
      buffers: "250.0000",
      after_buffers: "750.0000",
    });
    show();
    const figure = await cell();
    expect(value(figure)).toHaveTextContent(/^€1,000\.00$/);
    // Home's first and largest figure.
    expect(value(figure)).toHaveClass("text-4xl", "sm:text-5xl");
    expect(note(figure)).toHaveTextContent(/^In 1 everyday account$/);
    const page = document.body;
    expect(page).not.toHaveTextContent(/after buffers/i);
    expect(page).not.toHaveTextContent("€750.00");
    // Cash available's note is back to its account count alone.
    const cash = screen.getByTestId("currency-totals");
    expect(cash).toHaveTextContent(/across 1 account/i);
    expect(cash).not.toHaveTextContent(/everyday/i);
  });

  test("its label links to the plan when the plan page is on", async () => {
    everyday();
    show();
    const figure = await cell();
    const link = within(figure).getByRole("link", { name: "Everyday money" });
    expect(link).toHaveAttribute("href", "/plan");
  });

  test("its label is plain text when the plan page is turned off", async () => {
    everyday();
    planOff();
    show();
    const b = await band();
    // The band appears before the setting loads; wait for the plan link to settle away.
    await waitFor(() =>
      expect(
        within(b).queryByRole("link", { name: "Everyday money" }),
      ).not.toBeInTheDocument(),
    );
    expect(terms(b)).toHaveLength(1);
  });

  test("sums several everyday accounts into one figure, with the count in its note", async () => {
    everyday({ accounts: 2, total: "1500.0000" });
    show();
    const figure = await cell();
    expect(value(figure)).toHaveTextContent(/^€1,500\.00$/);
    expect(note(figure)).toHaveTextContent(/^Across 2 everyday accounts$/);
    expect(terms(await band())).toHaveLength(1);
  });

  test("a negative total keeps its minus sign and is red", async () => {
    everyday({ total: "-20.0000", buffers: "0", after_buffers: "-20.0000" });
    show();
    const figure = await cell();
    // formatMoney writes the true minus sign (U+2212), never the hyphen.
    expect(within(figure).getByText("−€20.00")).toHaveClass("text-danger");
  });

  test("a positive total is not red", async () => {
    everyday();
    show();
    const figure = await cell();
    expect(within(figure).getByText("€1,000.00")).not.toHaveClass(
      "text-danger",
    );
  });

  test("is absent when no account is everyday", async () => {
    let asked = false;
    server.use(
      http.get("/api/v1/plan/everyday", () => {
        asked = true;
        return HttpResponse.json(
          everydayFixture({
            accounts: 0,
            total: "0",
            buffers: "0",
            after_buffers: "0",
          }),
        );
      }),
    );
    show();
    const b = await band();
    await waitFor(() => expect(asked).toBe(true));
    expect(terms(b)).toHaveLength(0);
    // Cash available takes the large figure and Sync, with a way to mark an everyday account.
    expect(
      within(b)
        .getAllByRole("term")
        .map((t) => t.textContent),
    ).toEqual(["Cash available"]);
    expect(
      within(screen.getByTestId("currency-totals")).getAllByRole(
        "definition",
      )[0],
    ).toHaveClass("text-4xl");
    expect(
      within(b).getByRole("link", {
        name: "Mark an everyday account in Monthly plan",
      }),
    ).toHaveAttribute("href", "/plan");
  });

  test("with the plan page off, no account is everyday and no hint points there", async () => {
    planOff();
    show();
    const b = await band();
    await waitFor(() =>
      expect(within(b).queryByRole("link")).not.toBeInTheDocument(),
    );
    expect(b).toHaveTextContent("Cash available");
  });

  test("Hide amounts blurs its value", async () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    everyday();
    show();
    const figure = await cell();
    // The figure stays in the DOM but blurred and aria-hidden; screen readers get "hidden".
    expect(within(figure).getByText("€1,000.00")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(value(figure)).toHaveTextContent(/hidden/i);
    expect(note(figure)).toHaveTextContent(/^In 1 everyday account$/);
  });

  test("reads Everyday money, Liquid, Net worth, Cash available, Investments, then the month", async () => {
    everyday();
    server.use(
      http.get("/api/v1/networth", () => HttpResponse.json(netWorthFixture())),
      http.get("/api/v1/investments/overview", () =>
        HttpResponse.json(overviewFixture()),
      ),
    );
    show();
    const b = await band();
    await waitFor(() => expect(terms(b)).toHaveLength(1));
    expect(
      within(b)
        .getAllByRole("term")
        .map((t) => t.textContent),
    ).toEqual([
      "Everyday money",
      "Liquid",
      "Net worth",
      "Cash available",
      "Investments",
    ]);
    const month = await screen.findByRole("region", {
      name: /this month at a glance/i,
    });
    expect(
      within(month)
        .getAllByRole("term")
        .map((t) => t.textContent),
    ).toEqual([
      expect.stringMatching(/^spent in/i),
      expect.stringMatching(/^income in/i),
      expect.stringMatching(/^net in/i),
    ]);
    // No plan figure: the plan has its own page.
    expect(screen.queryByText(/^[A-Z][a-z]+ plan$/)).not.toBeInTheDocument();
  });

  test("the band still shows, without the figure, when the everyday request fails", async () => {
    server.use(
      http.get("/api/v1/plan/everyday", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );
    show();
    const b = await band();
    expect(b).toHaveTextContent("Cash available");
    expect(b).not.toHaveTextContent(/everyday/i);
  });

  test("a 500 is not retried: the band shows promptly, without the figure", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/plan/everyday", () => {
        calls += 1;
        return HttpResponse.json({ detail: "boom" }, { status: 500 });
      }),
    );
    server.use(
      household({}),
      http.get("/api/v1/accounts", () => HttpResponse.json([account()])),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    );
    // The app's own retry defaults (the test client turns retries off).
    render(
      <TestProviders queryClient={new QueryClient()}>
        <HomePage />
      </TestProviders>,
    );
    // Well inside the default retry back-off (about 1 s for the first retry).
    const b = await screen.findByRole(
      "region",
      { name: "Money now" },
      { timeout: 700 },
    );
    expect(b).not.toHaveTextContent(/everyday/i);
    expect(calls).toBe(1);
  });

  test("the everyday request starts without waiting for the accounts", async () => {
    let everydayAsked = false;
    server.use(
      http.get("/api/v1/accounts", async () => {
        await delay("infinite");
        return HttpResponse.json([]);
      }),
      http.get("/api/v1/plan/everyday", () => {
        everydayAsked = true;
        return HttpResponse.json(everydayFixture());
      }),
    );
    render(
      <TestProviders>
        <HomePage />
      </TestProviders>,
    );
    await waitFor(() => expect(everydayAsked).toBe(true));
  });

  test("the band waits for the everyday request, so the figure never pops in", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/v1/plan/everyday", async () => {
        await gate;
        return HttpResponse.json(everydayFixture());
      }),
    );
    show();
    await screen.findByRole("heading", { level: 1, name: "Dashboard" });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByTestId("currency-totals")).not.toBeInTheDocument();
    release();
    const figure = await cell();
    expect(value(figure)).toHaveTextContent("€1,000.00");
  });
});

describe("the investments figure", () => {
  // "Last 30 days" is 30 days back from finpanel's day.
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-10-24T09:00:00Z"),
    }),
  );
  afterEach(() => vi.useRealTimers());
  const holdings = (over: Parameters<typeof overviewFixture>[0] = {}) =>
    server.use(
      http.get("/api/v1/investments/overview", () =>
        HttpResponse.json(overviewFixture(over)),
      ),
    );
  const band = () => screen.findByRole("region", { name: "Money now" });
  const terms = (b: HTMLElement) =>
    within(b)
      .queryAllByRole("term")
      .filter((t) => t.textContent === "Investments");
  /** The figure's cell: the <div> holding its <dt> label and <dd> value and note. */
  const cell = async () => {
    const b = await band();
    await waitFor(() => expect(terms(b)).toHaveLength(1));
    return terms(b)[0]!.parentElement!.parentElement!;
  };
  const value = (figure: HTMLElement) =>
    within(figure).getAllByRole("definition")[0]!;
  const note = (figure: HTMLElement) =>
    within(figure).getAllByRole("definition")[1]!;

  test("shows only when there are holdings", async () => {
    // The default overview has no lines: no figure.
    const { unmount } = show();
    const empty = await band();
    expect(terms(empty)).toHaveLength(0);
    expect(empty).not.toHaveTextContent(/investments/i);
    unmount();

    holdings();
    show();
    const figure = await cell();
    const link = within(figure).getByRole("link", { name: "Investments" });
    expect(link).toHaveAttribute("href", "/investments");
    expect(value(figure)).toHaveTextContent(/^€1,700\.00$/);
  });

  test("Cash available is unchanged by holdings", async () => {
    holdings();
    show();
    await cell();
    const cash = screen.getByTestId("currency-totals");
    // The one account's balance alone: the holdings' €1,700.00 is never added to it.
    expect(within(cash).getAllByRole("definition")[0]).toHaveTextContent(
      /^€2,480\.15$/,
    );
    expect(cash).toHaveTextContent(/across 1 account/i);
  });

  test("says the change over the last 30 days, then the market's part with an arrow", async () => {
    holdings();
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(
      /^\+€50\.00 Market up 3\.0%.* · last 30 days$/,
    );
    expect(
      within(figure).getByText("+€50.00").closest(".text-success"),
    ).not.toBeNull();
    // The % at the note's size, green as it is up, with the money put in, in its tooltip.
    const pct = within(figure).getByRole("button", { name: "Market up 3.0%" });
    expect(pct.closest(".text-xs.text-success")).not.toBeNull();
    expect(pct).toHaveAccessibleDescription("Nothing put in or taken out");
  });

  test("a fall keeps its minus sign and is red, the amount and the ▼ % alike (Ruling 44)", async () => {
    holdings({
      last_30_days: {
        base_day: "2026-09-24",
        change: "-75.50",
        pct: "-4.25",
        added: "0.00",
        left_out: 0,
      },
    });
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(
      /^−€75\.50 Market down 4\.3%.* · last 30 days$/,
    );
    expect(
      within(figure).getByText("−€75.50").closest(".text-danger"),
    ).not.toBeNull();
    expect(
      within(figure)
        .getByRole("button", { name: "Market down 4.3%" })
        .closest(".text-xs.text-danger"),
    ).not.toBeNull();
  });

  test("money put in is in the %'s tooltip, not the note", async () => {
    holdings({
      last_30_days: {
        base_day: "2026-09-24",
        change: "5102.00",
        pct: "2.04",
        added: "5000.00",
        left_out: 0,
      },
    });
    show();
    const figure = await cell();
    expect(
      within(figure).getByRole("button", { name: "Market up 2.0%" }),
    ).toHaveAccessibleDescription("€5,000.00 put in");
  });

  test("money taken out is said as taken out", async () => {
    holdings({
      last_30_days: {
        base_day: "2026-09-24",
        change: "-1180.00",
        pct: "1.67",
        added: "-1200.00",
        left_out: 0,
      },
    });
    show();
    const figure = await cell();
    // The amount fell, the market rose: each part in its own sign's colour.
    const pct = within(figure).getByRole("button", { name: "Market up 1.7%" });
    expect(pct.closest(".text-success")).not.toBeNull();
    expect(pct).toHaveAccessibleDescription("€1,200.00 taken out");
  });

  test("a line sold out this month is not counted as a holding", async () => {
    holdings({
      last_30_days: null,
      groups: [
        { kind: "etf", value: "1200.00", lines: [lineFixture()] },
        {
          kind: "crypto",
          value: "0.00",
          lines: [
            coinLine({
              units: "0.0000000000",
              value: "0.0000",
              sold_out: true,
            }),
          ],
        },
      ],
    });
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(/^In 1 holding$/);
  });

  test('a shorter history keeps "last 30 days" and says its start behind an ⓘ', async () => {
    holdings({
      last_30_days: {
        base_day: "2026-10-23",
        change: "12.00",
        pct: "0.71",
        added: "0.00",
        left_out: 0,
      },
    });
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(
      /^\+€12\.00 Market up 0\.7%.* · last 30 days$/,
    );
    expect(
      within(note(figure)).getByRole("button", { name: "Starts 23 Oct" }),
    ).toHaveAccessibleDescription("From 23 Oct");
  });

  test("no change over a shorter history keeps the words and the ⓘ", async () => {
    holdings({
      last_30_days: {
        base_day: "2026-10-23",
        change: "0.00",
        pct: "0.00",
        added: "0.00",
        left_out: 0,
      },
    });
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(/^No change in 30 days/);
    expect(
      within(note(figure)).getByRole("button", { name: "Starts 23 Oct" }),
    ).toHaveAccessibleDescription("From 23 Oct");
  });

  test("no change says so in words", async () => {
    holdings({
      last_30_days: {
        base_day: "2026-09-24",
        change: "0.00",
        pct: "0.00",
        added: "0.00",
        left_out: 0,
      },
    });
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(/^No change in 30 days$/);
  });

  test("holdings no source has priced yet say so, not just €0.00", async () => {
    holdings({
      worth: "0.00",
      unpriced: 1,
      groups: [
        {
          kind: "etf",
          value: "0.00",
          lines: [lineFixture({ price: null, value: null })],
        },
      ],
    });
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(/^Waiting for prices$/);
  });

  test("before the first valuation it counts the holdings", async () => {
    holdings({ last_30_days: null });
    show();
    const figure = await cell();
    expect(note(figure)).toHaveTextContent(/^In 2 holdings$/);
  });

  test("Hide amounts blurs its value and its change", async () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    holdings();
    show();
    const figure = await cell();
    expect(within(figure).getByText("€1,700.00")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(within(figure).getByText("+€50.00")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  test("is absent, and the overview never asked for, when the page is turned off", async () => {
    let asked = false;
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          { key: "navigation.enabled_pages", value: ["expenses"] },
        ]),
      ),
    );
    // The settings load first, so the overview is never wanted.
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    server.use(
      household({}),
      http.get("/api/v1/accounts", () => HttpResponse.json([account()])),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
      http.get("/api/v1/investments/overview", () => {
        asked = true;
        return HttpResponse.json(overviewFixture());
      }),
    );
    await qc.prefetchQuery({
      queryKey: ["settings-schema"],
      queryFn: async () => [
        { key: "navigation.enabled_pages", value: ["expenses"] },
      ],
    });
    render(
      <TestProviders queryClient={qc}>
        <HomePage />
      </TestProviders>,
    );
    const b = await band();
    await screen.findByText(/spent in/i);
    expect(terms(b)).toHaveLength(0);
    expect(asked).toBe(false);
  });

  test("the band still shows, without the figure, when the overview fails", async () => {
    server.use(
      http.get("/api/v1/investments/overview", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );
    show();
    const b = await band();
    expect(b).toHaveTextContent("Cash available");
    expect(terms(b)).toHaveLength(0);
  });

  test("the band waits for the overview, so the figure never pops in", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/v1/investments/overview", async () => {
        await gate;
        return HttpResponse.json(overviewFixture());
      }),
    );
    show();
    await screen.findByRole("heading", { level: 1, name: "Dashboard" });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByTestId("currency-totals")).not.toBeInTheDocument();
    release();
    const figure = await cell();
    expect(value(figure)).toHaveTextContent("€1,700.00");
  });
});

describe("the net worth figure", () => {
  const netWorth = (over: Parameters<typeof netWorthFixture>[0] = {}) =>
    server.use(
      http.get("/api/v1/networth", () =>
        HttpResponse.json(netWorthFixture(over)),
      ),
    );
  const band = () => screen.findByRole("region", { name: "Money now" });
  const terms = (b: HTMLElement) =>
    within(b)
      .queryAllByRole("term")
      .filter((t) => t.textContent === "Net worth");
  const cashValue = () =>
    within(screen.getByTestId("currency-totals")).getAllByRole(
      "definition",
    )[0]!;

  test("Liquid and Net worth follow the large figure, linking to the Net worth page", async () => {
    netWorth();
    show();
    const b = await band();
    await waitFor(() => expect(terms(b)).toHaveLength(1));
    expect(
      within(b)
        .getAllByRole("term")
        .map((t) => t.textContent),
    ).toEqual(["Cash available", "Liquid", "Net worth"]);
    expect(within(b).getByRole("link", { name: "Net worth" })).toHaveAttribute(
      "href",
      "/net-worth",
    );
    expect(b).toHaveTextContent("€412,345.67");
    expect(b).toHaveTextContent("€98,765.43");
  });

  test("is absent while nothing is counted", async () => {
    show();
    const b = await band();
    await screen.findByText(/spent in/i);
    expect(terms(b)).toHaveLength(0);
    expect(cashValue()).toHaveClass("text-4xl");
  });

  test("is absent, and never asked for, when the Net worth page is turned off", async () => {
    let asked = false;
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          { key: "navigation.enabled_pages", value: ["expenses"] },
        ]),
      ),
      http.get("/api/v1/networth", () => {
        asked = true;
        return HttpResponse.json(netWorthFixture());
      }),
    );
    // The settings load first, so /networth is never wanted.
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await qc.prefetchQuery({
      queryKey: ["settings-schema"],
      queryFn: async () => [
        { key: "navigation.enabled_pages", value: ["expenses"] },
      ],
    });
    server.use(
      household({}),
      http.get("/api/v1/accounts", () => HttpResponse.json([account()])),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    );
    render(
      <TestProviders queryClient={qc}>
        <HomePage />
      </TestProviders>,
    );
    const b = await band();
    await screen.findByText(/spent in/i);
    expect(terms(b)).toHaveLength(0);
    expect(asked).toBe(false);
    expect(cashValue()).toHaveClass("text-4xl");
  });

  test("the band still shows, without the figure, when /networth fails", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/networth", () => {
        calls += 1;
        return HttpResponse.json({ detail: "boom" }, { status: 500 });
      }),
      household({}),
      http.get("/api/v1/accounts", () => HttpResponse.json([account()])),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    );
    // The app's own retry defaults (the test client turns retries off): a failure is not
    // retried, so the band shows promptly.
    render(
      <TestProviders queryClient={new QueryClient()}>
        <HomePage />
      </TestProviders>,
    );
    const b = await screen.findByRole(
      "region",
      { name: "Money now" },
      { timeout: 700 },
    );
    expect(b).toHaveTextContent("Cash available");
    expect(terms(b)).toHaveLength(0);
    expect(calls).toBe(1);
    expect(cashValue()).toHaveClass("text-4xl");
  });

  test("the band waits for /networth, so the figure never pops in", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/v1/networth", async () => {
        await gate;
        return HttpResponse.json(netWorthFixture());
      }),
    );
    show();
    await screen.findByRole("heading", { level: 1, name: "Dashboard" });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.queryByTestId("currency-totals")).not.toBeInTheDocument();
    release();
    const b = await band();
    expect(terms(b)).toHaveLength(1);
  });
});

describe("the trackers' totals", () => {
  const figures = (kind: "in" | "out" | "both", over = {}) => ({
    kind,
    period: "all",
    years: [2025, 2026],
    first_month: "2025-03",
    granularity: "month",
    earned: null,
    spent: null,
    money_in: null,
    money_out: null,
    result: null,
    series: [],
    pending_total: "0",
    other_currency: 0,
    ...over,
  });
  const serveTrackers = (list: ReturnType<typeof tracker>[]) => {
    const asked: string[] = [];
    server.use(
      http.get("/api/v1/trackers", () => HttpResponse.json(list)),
      http.get("/api/v1/trackers/:id/figures", ({ params, request }) => {
        asked.push(new URL(request.url).searchParams.get("period")!);
        const tr = list.find((x) => x.id === params.id)!;
        return HttpResponse.json(
          tr.kind === "in"
            ? figures("in", { earned: "1250.0000" })
            : tr.kind === "out"
              ? figures("out", { spent: "48210.5000" })
              : figures("both", {
                  money_in: "900.0000",
                  money_out: "1150.0000",
                  result: "-250.0000",
                }),
        );
      }),
    );
    return asked;
  };
  const card = () =>
    screen
      .findByRole("heading", { name: "Trackers" })
      .then((h) => h.closest("section")!);

  test("each active tracker's total since it started, by its kind, linking to it", async () => {
    const asked = serveTrackers([
      tracker({
        id: "t-cabin",
        name: "Cabin build",
        kind: "out",
        sort_order: 1,
      }),
      tracker({
        id: "t-stall",
        name: "Pottery stall",
        kind: "both",
        sort_order: 0,
      }),
      tracker({ id: "t-lessons", name: "Lessons", kind: "in", sort_order: 2 }),
      tracker({
        id: "t-old",
        name: "Old shed",
        kind: "out",
        archived_at: "2026-01-01T00:00:00Z",
      }),
    ]);
    show();
    const c = await card();
    expect(c).toHaveTextContent("All time");
    const rows = within(c).getAllByRole("listitem");
    expect(rows.map((r) => within(r).getByRole("link").textContent)).toEqual([
      "Pottery stall",
      "Cabin build",
      "Lessons",
    ]);
    expect(
      within(rows[1]!).getByRole("link", { name: "Cabin build" }),
    ).toHaveAttribute("href", "/trackers/t-cabin");
    await within(rows[1]!).findByText("€48,210.50");
    expect(rows[1]).toHaveTextContent(/^Cabin buildSpent€48,210\.50$/);
    expect(rows[2]).toHaveTextContent(/^LessonsEarned€1,250\.00$/);
    // In and out: the result, signed and toned, with each side beside it.
    expect(rows[0]).toHaveTextContent(
      /^Pottery stallResult · In €900\.00 · Out €1,150\.00−€250\.00$/,
    );
    expect(
      within(rows[0]!).getByText("−€250.00").closest(".text-danger"),
    ).not.toBeNull();
    expect(asked.every((p) => p === "all")).toBe(true);
  });

  test("five at most, then a link to all of them", async () => {
    serveTrackers(
      Array.from({ length: 7 }, (_, i) =>
        tracker({
          id: `t${i}`,
          name: `Project ${i}`,
          kind: "out",
          sort_order: i,
        }),
      ),
    );
    show();
    const c = await card();
    expect(within(c).getAllByRole("listitem")).toHaveLength(5);
    expect(
      within(c).getByRole("link", { name: "View all 7 trackers" }),
    ).toHaveAttribute("href", "/admin/trackers");
  });

  test("Hide amounts blurs every total", async () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    serveTrackers([
      tracker({ id: "t-cabin", name: "Cabin build", kind: "out" }),
    ]);
    show();
    const c = await card();
    expect(await within(c).findByText("€48,210.50")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  test("no card without an active tracker, nor with the Trackers page off", async () => {
    const { unmount } = show();
    await screen.findByTestId("currency-totals");
    expect(screen.queryByRole("heading", { name: "Trackers" })).toBeNull();
    unmount();

    serveTrackers([
      tracker({ id: "t-cabin", name: "Cabin build", kind: "out" }),
    ]);
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          { key: "navigation.enabled_pages", value: ["expenses"] },
        ]),
      ),
    );
    show();
    await screen.findByTestId("currency-totals");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("heading", { name: "Trackers" })).toBeNull();
  });
});

test("no plan figure, biggest categories, to-categorise list or accounts list on Home", async () => {
  server.use(
    http.get("/api/v1/plan/current", () =>
      HttpResponse.json(currentFixture({ status: "ready" })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(
        summary({
          booked: 5,
          spent: "1600.0000",
          unsorted: 2,
          categories: [{ category_id: "c-rent", total: "-1000.0000" }],
        }),
      ),
    ),
  );
  show();
  await screen.findByRole("region", { name: /this month at a glance/i });
  for (const heading of [
    "Biggest spending categories",
    "To categorise",
    "Accounts",
  ])
    expect(screen.queryByRole("heading", { name: heading })).toBeNull();
  expect(screen.queryByText(/^[A-Z][a-z]+ plan$/)).toBeNull();
  // The month's figures still say they may change, with the way to the entries.
  expect(
    screen.getByRole("link", {
      name: "2 entries to categorise · figures may change",
    }),
  ).toBeInTheDocument();
});
