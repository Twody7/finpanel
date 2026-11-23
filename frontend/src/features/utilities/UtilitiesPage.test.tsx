import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { UtilitiesOut } from "./api";
import {
  HEATING_ID,
  powerWithFigures,
  utilitiesFixture,
  utilityFixture,
  WATER_ID,
  yearMonths,
} from "./fixtures";
import { validateUtilitiesSearch } from "./search";
import { UtilitiesPage } from "./UtilitiesPage";

const POWER = powerWithFigures();
const WATER = utilityFixture({
  category_id: WATER_ID,
  name: "Water",
  emoji: "💧",
  unit: "m³",
});
const HEATING = utilityFixture({
  category_id: HEATING_ID,
  name: "Heating",
  emoji: "🔥",
  unit: "kWh",
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => vi.useRealTimers());

/** The API: each year's answer, or a function that waits before answering. */
function serve(
  byYear: Record<number, UtilitiesOut | (() => Promise<Response>)>,
) {
  const asked: number[] = [];
  server.use(
    http.get("/api/v1/utilities", ({ request }) => {
      const year = Number(
        new URL(request.url).searchParams.get("year") ?? "2026",
      );
      asked.push(year);
      const answer = byYear[year];
      if (typeof answer === "function") return answer();
      if (!answer) return problem(422, "unprocessable", "No such year");
      return HttpResponse.json(answer);
    }),
  );
  return asked;
}

function showAt(path: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <UtilitiesPage />
      </TestProviders>
    ),
  });
  const utilities = createRoute({
    getParentRoute: () => rootRoute,
    path: "/utilities/{-$tab}",
    validateSearch: validateUtilitiesSearch,
  });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([utilities]),
    history,
  });
  render(<RouterProvider router={router} />);
  return { history, user: userEvent.setup() };
}

test("no utilities shows the empty state with Go to Categories", async () => {
  serve({ 2026: utilitiesFixture({ utilities: [] }) });
  showAt("/utilities");
  expect(
    await screen.findByRole("heading", { name: "No utilities yet" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Utilities are expense categories marked Utility in Admin → Categories. Mark one to track what it uses and costs.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Go to Categories" }),
  ).toHaveAttribute("href", "/admin/categories");
  expect(
    screen.getByRole("heading", { level: 1, name: "Utilities" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Year" })).not.toBeInTheDocument();
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  await waitFor(() => expect(document.title).toMatch(/^Utilities — /));
});

test("tabs per utility in order, tab in the URL, unknown tab falls back to the first", async () => {
  serve({ 2026: utilitiesFixture({ utilities: [POWER, WATER, HEATING] }) });
  const { history, user } = showAt("/utilities/not-a-utility");
  const strip = await screen.findByRole("tablist", { name: "Utilities" });
  expect(
    within(strip)
      .getAllByRole("tab")
      .map((t) => t.textContent),
  ).toEqual(["⚡Power", "💧Water", "🔥Heating"]);
  await waitFor(() =>
    expect(history.location.pathname).toBe(`/utilities/${POWER.category_id}`),
  );
  expect(within(strip).getByRole("tab", { name: /Power/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const panel = screen.getByRole("tabpanel");
  expect(panel).toHaveAttribute(
    "aria-labelledby",
    within(strip).getByRole("tab", { name: /Power/ }).id,
  );

  await user.click(within(strip).getByRole("tab", { name: /Water/ }));
  await waitFor(() =>
    expect(history.location.pathname).toBe(`/utilities/${WATER_ID}`),
  );
  expect(
    await screen.findByRole("textbox", { name: "Used in March 2026, m³" }),
  ).toBeInTheDocument();
});

test("a tab in the URL opens that utility", async () => {
  serve({ 2026: utilitiesFixture({ utilities: [POWER, WATER, HEATING] }) });
  showAt(`/utilities/${HEATING_ID}`);
  const strip = await screen.findByRole("tablist", { name: "Utilities" });
  expect(within(strip).getByRole("tab", { name: /Heating/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("year switcher bounded by years", async () => {
  const at = (year: number) =>
    utilitiesFixture({
      year,
      years: [2024, 2025, 2026],
      utilities: [utilityFixture({ months: yearMonths(year) })],
    });
  serve({ 2024: at(2024), 2025: at(2025), 2026: at(2026) });
  const { history, user } = showAt("/utilities?year=2025");
  const group = await screen.findByRole("group", { name: "Year" });
  await waitFor(() =>
    expect(within(group).getByText("2025")).toBeInTheDocument(),
  );
  const previous = within(group).getByRole("button", { name: "Previous year" });
  const next = within(group).getByRole("button", { name: "Next year" });
  expect(previous).toBeEnabled();
  expect(next).toBeEnabled();

  await user.click(previous);
  await waitFor(() => expect(history.location.search).toContain("year=2024"));
  await waitFor(() => expect(previous).toBeDisabled());
  expect(within(group).getByText("2024")).toBeInTheDocument();
  expect(
    await screen.findByRole("table", { name: "By month, 2024" }),
  ).toBeInTheDocument();

  await user.click(next);
  await user.click(next);
  await waitFor(() => expect(history.location.search).toContain("year=2026"));
  await waitFor(() => expect(next).toBeDisabled());
});

test("a year outside the years goes to the nearest one", async () => {
  const asked = serve({
    2025: utilitiesFixture({ year: 2025, years: [2025, 2026] }),
    2026: utilitiesFixture(),
  });
  const { history } = showAt("/utilities?year=2031");
  expect(
    await screen.findByRole("table", { name: "By month, 2026" }),
  ).toBeInTheDocument();
  // Never asked for a year to come.
  expect(asked).not.toContain(2031);
  await waitFor(() => expect(history.location.search).toContain("year=2026"));
});

test("with no year in the address, the server's year is shown, not the browser's", async () => {
  // Half past midnight on 1 January east of UTC: the server is still in 2026.
  vi.setSystemTime(new Date(2027, 0, 1, 0, 30));
  const queries: (string | null)[] = [];
  server.use(
    http.get("/api/v1/utilities", ({ request }) => {
      const year = new URL(request.url).searchParams.get("year");
      queries.push(year);
      if (year === "2027") return problem(422, "unprocessable", "To come");
      return HttpResponse.json(
        utilitiesFixture({
          year: year === null ? 2026 : Number(year),
          years: [2025, 2026],
          current_month: "2026-12",
        }),
      );
    }),
  );
  const { history } = showAt("/utilities");
  expect(
    await screen.findByRole("table", { name: "By month, 2026" }),
  ).toBeInTheDocument();
  const group = screen.getByRole("group", { name: "Year" });
  expect(within(group).getByText("2026")).toBeInTheDocument();
  expect(
    within(group).getByRole("button", { name: "Next year" }),
  ).toBeDisabled();
  // The first ask names no year; the browser's 2027 is never asked for.
  expect(queries[0]).toBeNull();
  expect(queries).not.toContain("2027");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // The address stays without a year.
  expect(history.location.search).not.toContain("year=");
});

test("a utility with no unit shows the info alert with Add a unit and the Paid row only", async () => {
  const bare = utilityFixture({ unit: null });
  serve({ 2026: utilitiesFixture({ utilities: [bare] }) });
  showAt("/utilities");
  expect(
    await screen.findByText(
      "Add a unit to Power to track how much it uses. Until then, only what it costs shows.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Add a unit" })).toHaveAttribute(
    "href",
    `/admin/categories?category=${bare.category_id}`,
  );
  const table = screen.getByRole("table", { name: "By month, 2026" });
  expect(
    within(table)
      .getAllByRole("rowheader")
      .map((h) => h.textContent),
  ).toEqual(["Paid"]);
  // Import stays: the sheet's Paid can still come in.
  expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
});

test("first load failure shows the danger alert", async () => {
  server.use(
    http.get("/api/v1/utilities", () =>
      problem(500, "server-error", "The figures could not be read."),
    ),
  );
  showAt("/utilities");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The figures could not be read.",
  );
  expect(
    screen.getByRole("heading", { level: 1, name: "Utilities" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Year" })).not.toBeInTheDocument();
});

test("year change keeps the old year on screen", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  serve({
    2026: utilitiesFixture({ utilities: [POWER] }),
    2025: async () => {
      await held;
      return HttpResponse.json(
        utilitiesFixture({
          year: 2025,
          utilities: [utilityFixture({ months: yearMonths(2025) })],
        }),
      );
    },
  });
  const { user } = showAt("/utilities");
  expect(
    await screen.findByRole("table", { name: "By month, 2026" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Previous year" }));
  // The old year stays, marked busy, with no skeletons.
  await waitFor(() =>
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-busy", "true"),
  );
  expect(
    screen.getByRole("table", { name: "By month, 2026" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("textbox", { name: "Used in March 2026, kWh" }),
  ).toHaveValue("312");
  release();
  expect(
    await screen.findByRole("table", { name: "By month, 2025" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("tabpanel")).not.toHaveAttribute("aria-busy", "true");
});

test("a month header writes month to the URL and is pressed", async () => {
  serve({ 2026: utilitiesFixture({ utilities: [POWER] }) });
  const { history, user } = showAt("/utilities");
  // Without a month in the URL, M is the latest month with a reading.
  const march = await screen.findByRole("button", {
    name: "Compare March 2026",
  });
  expect(march).toHaveAttribute("aria-pressed", "true");
  expect(history.location.search).not.toContain("month=");
  await user.click(
    screen.getByRole("button", { name: "Compare January 2026" }),
  );
  await waitFor(() =>
    expect(history.location.search).toContain("month=2026-01"),
  );
  expect(
    screen.getByRole("button", { name: "Compare January 2026" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(march).toHaveAttribute("aria-pressed", "false");
});

test("choosing a month leaves the page where it was scrolled", async () => {
  serve({ 2026: utilitiesFixture({ utilities: [POWER] }) });
  const { history, user } = showAt("/utilities");
  await screen.findByRole("button", { name: "Compare March 2026" });
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  try {
    await user.click(
      screen.getByRole("button", { name: "Compare January 2026" }),
    );
    await waitFor(() =>
      expect(history.location.search).toContain("month=2026-01"),
    );
    await user.click(screen.getByRole("button", { name: /next month/i }));
    await waitFor(() =>
      expect(history.location.search).toContain("month=2026-02"),
    );
    expect(scrollTo).not.toHaveBeenCalled();
  } finally {
    scrollTo.mockRestore();
  }
});

test("a month from another year in the URL falls back to the default", async () => {
  serve({ 2026: utilitiesFixture({ utilities: [POWER] }) });
  showAt("/utilities?year=2026&month=2025-04");
  expect(
    await screen.findByRole("button", { name: "Compare March 2026" }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("a month Expenses covers says nothing was categorised", async () => {
  serve({ 2026: utilitiesFixture({ utilities: [POWER] }) });
  server.use(
    http.get("/api/v1/expenses/year", () =>
      HttpResponse.json({
        year: 2026,
        currency: "EUR",
        months: Array.from({ length: 12 }, (_, i) => ({
          month: `2026-${String(i + 1).padStart(2, "0")}`,
          source: i === 3 ? "live" : "empty",
          spent: "0.0000",
          income: "0.0000",
          net: "0.0000",
          categories: [],
          sorted_count: 0,
          transaction_count: 0,
          unsorted_out_total: "0.0000",
        })),
      }),
    ),
  );
  showAt("/utilities");
  expect(
    await screen.findByRole("button", {
      description: "Nothing categorised as Power in Apr yet",
    }),
  ).toHaveTextContent("—");
});

test("the chart's ticks come from the year before, and no year before the first is asked", async () => {
  const lastYear = utilitiesFixture({
    year: 2025,
    utilities: [
      utilityFixture({
        months: yearMonths(2025, { "03": { consumption: "288.0000" } }),
      }),
    ],
  });
  const asked = serve({
    2025: lastYear,
    2026: utilitiesFixture({ utilities: [POWER] }),
  });
  const { user } = showAt("/utilities");
  expect(
    await screen.findByRole("table", {
      name: "Used each month, 2026 and 2025",
    }),
  ).toBeInTheDocument();
  expect(document.querySelector('[data-tick="2026-03"]')).not.toBeNull();
  expect(screen.getByRole("region", { name: "Summary" })).toHaveTextContent(
    "312 kWh",
  );

  await user.click(screen.getByRole("button", { name: "Previous year" }));
  expect(
    await screen.findByRole("table", { name: "By month, 2025" }),
  ).toBeInTheDocument();
  // 2025 is the first year: nothing before it to draw.
  expect(asked).not.toContain(2024);
  expect(document.querySelectorAll("[data-tick]")).toHaveLength(0);
});

test("the band's switcher steps from January into December of the year before", async () => {
  serve({
    2025: utilitiesFixture({
      year: 2025,
      utilities: [utilityFixture({ months: yearMonths(2025) })],
    }),
    2026: utilitiesFixture({ utilities: [POWER] }),
  });
  const { history, user } = showAt("/utilities?year=2026&month=2026-01");
  const band = await screen.findByRole("region", { name: "Summary" });
  expect(within(band).getByText("January 2026")).toBeInTheDocument();
  await user.click(
    within(band).getByRole("button", { name: "Previous month" }),
  );
  await waitFor(() => {
    expect(history.location.search).toContain("year=2025");
    expect(history.location.search).toContain("month=2025-12");
  });
  expect(
    await screen.findByRole("button", { name: "Compare December 2025" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(within(band).getByText("December 2025")).toBeInTheDocument();
  // And back on into the shown year's months.
  expect(
    within(band).getByRole("button", { name: "Next month" }),
  ).toBeEnabled();
});
