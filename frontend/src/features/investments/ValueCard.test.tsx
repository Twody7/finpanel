import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { ValueHistory } from "./api";
import { overviewFixture } from "./fixtures";
import { InvestmentsPage } from "./InvestmentsPage";
import { ValueCard } from "./ValueCard";

// Invented figures only. Today is 24 Oct 2026.
const TODAY = "2026-10-24";

/** One point a day from `start` to today, the value rising a euro a day to `last`. */
function days(
  start: string,
  last: number,
  putIn: (i: number) => string = () => "0.0000",
) {
  const [y, m, d] = start.split("-").map(Number);
  const out = [];
  for (let i = 0; ; i++) {
    const day = new Date(Date.UTC(y!, m! - 1, d! + i))
      .toISOString()
      .slice(0, 10);
    out.push({ day, value: "", put_in: putIn(i) });
    if (day === TODAY) break;
  }
  return out.map((p, i) => ({
    ...p,
    value: `${last - (out.length - 1 - i)}.0000`,
  }));
}

function historyFixture(overrides: Partial<ValueHistory> = {}): ValueHistory {
  return {
    currency: "EUR",
    range: "last_30_days",
    nominal_start: "2026-09-24",
    step: "day",
    // 1670 on 24 Sep to 1700 today; the overview fixture's Last 30 days says +€50.00, ▲ 3.0%.
    points: days("2026-09-24", 1700),
    change: {
      base_day: "2026-09-24",
      change: "50.00",
      pct: "3.03",
      added: "0.00",
      left_out: 0,
    },
    ...overrides,
  };
}

function serveHistory(byRange: Partial<Record<string, ValueHistory>> = {}) {
  const urls: URL[] = [];
  server.use(
    http.get("/api/v1/investments/value-history", ({ request }) => {
      const url = new URL(request.url);
      urls.push(url);
      const range = url.searchParams.get("range") ?? "";
      return HttpResponse.json(
        byRange[range] ??
          historyFixture({ range: range as ValueHistory["range"] }),
      );
    }),
  );
  return urls;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
  // jsdom lays nothing out: give the plot a size so the lines draw.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: 600,
    height: 192,
    left: 0,
    top: 0,
    right: 600,
    bottom: 192,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.removeItem("finpanel.valueRange");
  localStorage.removeItem("finpanel.hideAmounts");
});

function renderCard(overview = overviewFixture()) {
  const view = render(<ValueCard overview={overview} />, {
    wrapper: TestProviders,
  });
  return Object.assign(userEvent.setup(), { unmount: view.unmount });
}

const card = () => within(screen.getByRole("region", { name: "Value" }));
const readout = () => screen.getByTestId("value-readout");
const plot = () => card().getByRole("group", { name: /value by day/ });

test("at rest the readout is today's point, the same figures as the KPI cell", async () => {
  serveHistory();
  renderCard();
  await waitFor(() => expect(readout()).toHaveTextContent("€1,700.00"));
  expect(readout()).toHaveTextContent("+€50.00");
  expect(readout()).toHaveTextContent("Market up 3.0%");
  expect(readout()).toHaveTextContent("Today · Nothing put in");
  expect(readout()).not.toHaveTextContent("From");
  // The range control names each KPI cell's period, the first pressed by default.
  const range = card().getByRole("group", { name: "Range" });
  expect(
    within(range)
      .getAllByRole("button")
      .map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
  ).toEqual([
    ["Last 30 days", "true"],
    ["Since January", "false"],
    ["All", "false"],
  ]);
});

test("the readout at rest matches the Last 30 days cell on the page", async () => {
  serveHistory();
  server.use(
    http.get("/api/v1/investments/overview", () =>
      HttpResponse.json(overviewFixture()),
    ),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
  await waitFor(() => expect(readout()).toHaveTextContent("€1,700.00"));
  const band = within(
    screen.getByRole("region", { name: "Your investments at a glance" }),
  );
  const cell = band.getByText("Last 30 days").closest("div")!.parentElement!;
  for (const figure of ["+€50.00", "3.0%"]) {
    expect(cell).toHaveTextContent(figure);
    expect(readout()).toHaveTextContent(figure);
  }
});

test("pointing at the plot shows that day's figures; leaving it returns to today", async () => {
  serveHistory({
    last_30_days: historyFixture({
      points: days("2026-09-24", 1700, (i) => (i >= 10 ? "20.0000" : "0.0000")),
      change: {
        base_day: "2026-09-24",
        change: "30.00",
        pct: "0.60",
        added: "20.00",
        left_out: 0,
      },
    }),
  });
  const user = renderCard();
  await waitFor(() => expect(readout()).toHaveTextContent("Today"));
  // 600px over 30 days: 20px a day. 0px is 24 Sep, the first point.
  await user.pointer({ target: plot(), coords: { clientX: 1, clientY: 50 } });
  expect(readout()).toHaveTextContent("24 Sept");
  expect(readout()).toHaveTextContent("€1,670.00");
  expect(readout()).toHaveTextContent("Nothing put in");
  expect(readout()).toHaveTextContent("Market unchanged 0.0%");
  // 4 Oct, the day the 20 went in: 10 days on, 10 euros up, all of it put in.
  await user.pointer({ target: plot(), coords: { clientX: 201, clientY: 50 } });
  expect(readout()).toHaveTextContent("4 Oct");
  expect(readout()).toHaveTextContent("€1,680.00");
  expect(readout()).toHaveTextContent("+€10.00");
  expect(readout()).toHaveTextContent("€20.00 put in");
  expect(readout()).toHaveTextContent("Market down 0.6%");
  expect(card().getByTestId("value-crosshair")).toBeInTheDocument();
  await user.unhover(plot());
  expect(readout()).toHaveTextContent("Today");
  expect(card().queryByTestId("value-crosshair")).not.toBeInTheDocument();
});

test("the keyboard walks the line: arrows, Home and End, Escape back to today", async () => {
  serveHistory();
  const user = renderCard();
  await waitFor(() => expect(readout()).toHaveTextContent("€1,700.00"));
  expect(plot()).toHaveAttribute("tabindex", "0");
  expect(plot()).toHaveAttribute("aria-describedby", readout().id);
  expect(readout()).not.toHaveAttribute("aria-live");
  act(() => plot().focus());
  // Announced only while the plot has focus.
  expect(readout()).toHaveAttribute("aria-live", "polite");
  expect(readout()).toHaveTextContent("Today");
  await user.keyboard("{ArrowLeft}");
  expect(readout()).toHaveTextContent("23 Oct");
  expect(readout()).toHaveTextContent("€1,699.00");
  await user.keyboard("{Home}");
  expect(readout()).toHaveTextContent("24 Sept");
  await user.keyboard("{ArrowRight}");
  expect(readout()).toHaveTextContent("25 Sept");
  await user.keyboard("{End}");
  expect(readout()).toHaveTextContent("Today");
  await user.keyboard("{ArrowLeft}{Escape}");
  expect(readout()).toHaveTextContent("Today");
  act(() => plot().blur());
  expect(readout()).not.toHaveAttribute("aria-live");
});

test("the range is remembered for every page and reload", async () => {
  const urls = serveHistory({
    since_year: historyFixture({
      range: "since_year",
      nominal_start: "2025-12-31",
      points: days("2025-12-31", 1700),
      change: {
        base_day: "2025-12-31",
        change: "300.00",
        pct: "21.43",
        added: "200.00",
        left_out: 0,
      },
    }),
  });
  const user = renderCard();
  await waitFor(() => expect(readout()).toHaveTextContent("+€50.00"));
  expect(urls.at(-1)!.searchParams.get("range")).toBe("last_30_days");
  await user.click(card().getByRole("button", { name: "Since January" }));
  expect(card().getByRole("button", { name: "Since January" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await waitFor(() => expect(readout()).toHaveTextContent("+€300.00"));
  expect(readout()).toHaveTextContent("€200.00 put in");
  expect(urls.at(-1)!.searchParams.get("range")).toBe("since_year");
  expect(localStorage.getItem("finpanel.valueRange")).toBe("since_year");

  // Another mount (a reload, a child's page) starts on it.
  user.unmount();
  renderCard();
  await waitFor(() =>
    expect(
      card().getByRole("button", { name: "Since January" }),
    ).toHaveAttribute("aria-pressed", "true"),
  );
});

test("storage that throws leaves the default range and still switches", async () => {
  serveHistory();
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  const user = renderCard();
  await waitFor(() => expect(readout()).toHaveTextContent("+€50.00"));
  await user.click(card().getByRole("button", { name: "All" }));
  expect(card().getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a history that starts later says so at rest: From 14 Oct", async () => {
  serveHistory({
    last_30_days: historyFixture({
      points: days("2026-10-14", 1700),
      change: {
        base_day: "2026-10-14",
        change: "10.00",
        pct: "0.59",
        added: "0.00",
        left_out: 0,
      },
    }),
  });
  const user = renderCard();
  await waitFor(() =>
    expect(readout()).toHaveTextContent("Today · Nothing put in · From 14 Oct"),
  );
  // Few points: each one has its marker.
  expect(card().getAllByTestId("value-marker")).toHaveLength(11);
  await user.pointer({ target: plot(), coords: { clientX: 1, clientY: 50 } });
  expect(readout()).not.toHaveTextContent("From");
});

test("the line takes the colour of the range's market %: green up, red down, blue flat", async () => {
  const stroke = () => card().getByTestId("value-line").getAttribute("stroke");
  serveHistory();
  const { unmount } = render(<ValueCard overview={overviewFixture()} />, {
    wrapper: TestProviders,
  });
  await waitFor(() => expect(stroke()).toBe("rgb(var(--success))"));
  unmount();

  for (const [pct, colour] of [
    ["-1.10", "rgb(var(--danger))"],
    ["0.04", "rgb(var(--chart-1))"],
    [null, "rgb(var(--chart-1))"],
  ] as const) {
    serveHistory({
      last_30_days: historyFixture({
        change: { ...historyFixture().change!, pct },
      }),
    });
    const view = render(<ValueCard overview={overviewFixture()} />, {
      wrapper: TestProviders,
    });
    await waitFor(() => expect(stroke()).toBe(colour));
    // The dotted line stays the muted grey whatever the sign.
    expect(card().getByTestId("value-put-in").getAttribute("stroke")).toBe(
      "rgb(var(--text-muted))",
    );
    view.unmount();
  }
});

test("a day-one history is ready tomorrow; nothing priced waits for prices; neither has a range", async () => {
  serveHistory({
    last_30_days: historyFixture({
      points: [{ day: TODAY, value: "1700.0000", put_in: "0.0000" }],
      change: null,
    }),
  });
  const { unmount } = render(<ValueCard overview={overviewFixture()} />, {
    wrapper: TestProviders,
  });
  expect(await screen.findByText("Ready tomorrow")).toBeInTheDocument();
  expect(readout()).toHaveTextContent("€1,700.00");
  expect(readout()).toHaveTextContent("Today");
  expect(
    card().queryByRole("group", { name: "Range" }),
  ).not.toBeInTheDocument();
  unmount();

  serveHistory();
  render(
    <ValueCard
      overview={overviewFixture({
        unpriced: 1,
        groups: [
          {
            kind: "etf",
            value: "0.00",
            lines: [
              {
                ...overviewFixture().groups[0]!.lines[0]!,
                value: null,
                price: null,
              },
            ],
          },
        ],
      })}
    />,
    { wrapper: TestProviders },
  );
  expect(await screen.findByText("Waiting for prices")).toBeInTheDocument();
  expect(readout()).toHaveTextContent("—");
  expect(
    card().queryByRole("group", { name: "Range" }),
  ).not.toBeInTheDocument();
});

test("a first load that fails says why and offers Retry", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/investments/value-history", () => {
      calls += 1;
      return calls === 1
        ? problem(500, "internal-error", "The figures could not be read.")
        : HttpResponse.json(historyFixture());
    }),
  );
  const user = renderCard();
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(readout()).toHaveTextContent("—");
  await user.click(retry);
  await waitFor(() => expect(readout()).toHaveTextContent("€1,700.00"));
});

test("a screen reader gets the figures as a table: every day of the 30, each month's last otherwise", async () => {
  serveHistory({
    all: historyFixture({
      range: "all",
      nominal_start: "2026-08-15",
      points: days("2026-08-15", 1700, (i) =>
        i >= 20 ? "500.0000" : "0.0000",
      ),
      change: {
        base_day: "2026-08-15",
        change: "570.00",
        pct: "6.07",
        added: "500.00",
        left_out: 0,
      },
    }),
  });
  const user = renderCard();
  await waitFor(() => expect(readout()).toHaveTextContent("+€50.00"));
  const table = card().getByRole("table", { name: "Value, Last 30 days" });
  expect(table).toHaveClass("sr-only");
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Day", "Value", "Put in", "Change", "Market"]);
  expect(within(table).getAllByRole("row")).toHaveLength(31 + 1);

  await user.click(card().getByRole("button", { name: "All" }));
  const all = await card().findByRole("table", { name: "Value, All" });
  const rows = within(all).getAllByRole("row").slice(1);
  expect(rows.map((r) => r.firstElementChild!.textContent)).toEqual([
    "31 Aug",
    "30 Sept",
    "Today",
  ]);
  expect(rows[2]).toHaveTextContent("€1,700.00+€500.00+€570.00Market up 6.1%");
});

test("Hide amounts blurs the amounts, never the % or the day", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  serveHistory();
  renderCard();
  await waitFor(() => expect(readout()).toHaveTextContent("3.0%"));
  expect(readout()).toHaveTextContent("Today");
  expect(within(readout()).getAllByText("hidden").length).toBeGreaterThan(0);
});
