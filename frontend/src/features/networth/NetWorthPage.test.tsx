import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { HistoryPoint, Item, NetWorth } from "./api";
import {
  emptyNetWorth,
  historyFixture,
  itemFixture,
  netWorthFixture,
} from "./fixtures";
import { NetWorthPage } from "./NetWorthPage";

function serve({
  netWorth = netWorthFixture(),
  history = historyFixture(),
  items = [itemFixture()],
  pages,
}: {
  netWorth?: NetWorth;
  history?: HistoryPoint[];
  items?: Item[];
  pages?: string[];
} = {}) {
  server.use(
    http.get("/api/v1/networth", () => HttpResponse.json(netWorth)),
    http.get("/api/v1/networth/history", () => HttpResponse.json(history)),
    http.get("/api/v1/networth/items", () => HttpResponse.json(items)),
  );
  if (pages)
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          {
            key: "navigation.enabled_pages",
            type: "json",
            is_secret: false,
            group: "general",
            label_key: "settings.navigation.pages",
            is_set: true,
            hint: null,
            value: pages,
          },
        ]),
      ),
    );
}

const renderPage = () => render(<NetWorthPage />, { wrapper: TestProviders });

const figures = async () =>
  within(await screen.findByRole("region", { name: "Net worth figures" }));

/** The figure's group in the band: its <dt> and the <dd>s after it. */
const cellOf = async (label: string) => {
  const band = await figures();
  const term = band.getByText(label, { selector: "dt, dt *" }).closest("dt")!;
  return within(term.parentElement as HTMLElement);
};

/** An element whose own text (children included) is exactly `text`. */
const exactly = (text: string) => (_: string, el: Element | null) =>
  el?.textContent === text &&
  [...(el?.children ?? [])].every((c) => c.textContent !== text);

test("shows Total and Liquid under the page's title", async () => {
  serve();
  renderPage();
  expect(
    await screen.findByRole("heading", { name: "Net worth", level: 1 }),
  ).toBeInTheDocument();
  const total = await cellOf("Total");
  expect(total.getByText("€412,345.67")).toBeInTheDocument();
  expect(
    total.getByText("Everything you own, minus debts"),
  ).toBeInTheDocument();
  const liquid = await cellOf("Liquid");
  expect(liquid.getByText("€98,765.43")).toBeInTheDocument();
});

test("both changes are signed amounts since their month end", async () => {
  serve();
  renderPage();
  const total = await cellOf("Total");
  expect(
    total.getByText(exactly("+€2,100.00 Up 0.5% since 31 Oct")),
  ).toBeInTheDocument();
  expect(
    total.getByText(exactly("−€1,050.00 Down 0.3% since 31 Dec")),
  ).toBeInTheDocument();
  const liquid = await cellOf("Liquid");
  expect(
    liquid.getByText(exactly("−€350.50 Down 0.4% since 31 Oct")),
  ).toBeInTheDocument();
  expect(
    liquid.getByText(exactly("€0.00 Unchanged 0.0% since 31 Dec")),
  ).toBeInTheDocument();
  // A rise is green, a fall red, as on Investments (Ruling 44); the sign still says it.
  expect(total.getByText("+€2,100.00").closest(".text-success")).not.toBeNull();
  expect(total.getByText("−€1,050.00").closest(".text-danger")).not.toBeNull();
  expect(liquid.getByText("€0.00").closest(".text-text-muted")).not.toBeNull();
});

test("each change shows its percentage after the amount, in the amount's own tone", async () => {
  serve();
  renderPage();
  const total = await cellOf("Total");
  // ▲ 0.51 rounds to 0.5%; the arrow carries the direction, the words are for a screen reader.
  const rise = total.getByText("0.5%");
  expect(rise.closest(".text-success")).not.toBeNull();
  expect(rise.closest("span.text-danger")).toBeNull();
  const line = rise.closest("span.whitespace-nowrap")!.parentElement!;
  expect(line.textContent).toMatch(/^\+€2,100\.00 Up 0\.5% since 31 Oct$/);
  expect(within(line).getByText("Up")).toHaveClass("sr-only");
  // A fall: red, as on Investments, a downward arrow, the sign dropped.
  const fall = total.getByText("0.3%");
  expect(fall.closest(".text-danger")).not.toBeNull();
  expect(fall.closest(".text-success")).toBeNull();
  expect(within(fall.parentElement!).getByText("Down")).toBeInTheDocument();
  // Zero is muted, with no arrow.
  const liquid = await cellOf("Liquid");
  const flat = liquid.getByText("0.0%");
  expect(flat.closest(".text-text-muted")).not.toBeNull();
  expect(flat.parentElement!.querySelector("svg")).toBeNull();
  expect(liquid.getByText("0.4%")).toBeInTheDocument();
});

test("a change with no percentage shows none", async () => {
  serve({
    netWorth: netWorthFixture({
      since_month_end: {
        base_day: "2026-10-31",
        total: "2100.0000",
        liquid: "10.0000",
        total_pct: "0.51",
        liquid_pct: null,
      },
      since_year_end: null,
    }),
  });
  renderPage();
  const liquid = await cellOf("Liquid");
  expect(liquid.getByText("+€10.00")).toBeInTheDocument();
  expect(liquid.queryByText(/%/)).not.toBeInTheDocument();
});

test("Hide amounts blurs the amounts and keeps the percentages", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    serve();
    renderPage();
    const total = await cellOf("Total");
    expect(total.getByText("+€2,100.00")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(total.getByText("0.5%")).not.toHaveAttribute("aria-hidden");
    expect(total.getByText("0.5%").closest("[aria-hidden=true]")).toBeNull();
  } finally {
    localStorage.clear();
  }
});

test("in January both changes compare with 31 December: one line", async () => {
  const base = {
    base_day: "2025-12-31",
    total: "500.0000",
    liquid: "20.0000",
    total_pct: "0.12",
    liquid_pct: "0.02",
  };
  serve({
    netWorth: netWorthFixture({
      as_of: "2026-01-12",
      since_month_end: base,
      since_year_end: base,
    }),
  });
  renderPage();
  const total = await cellOf("Total");
  expect(total.getAllByText(/since 31 Dec/)).toHaveLength(1);
});

test("with no month end yet, the cell says when changes start", async () => {
  serve({
    netWorth: netWorthFixture({ since_month_end: null, since_year_end: null }),
  });
  renderPage();
  const total = await cellOf("Total");
  expect(total.getByText("Changes from 30 Nov")).toBeInTheDocument();
  expect(total.queryByText(/since/)).not.toBeInTheDocument();
});

test("a negative Total is red, with its minus sign", async () => {
  serve({ netWorth: netWorthFixture({ total: "-1500.0000" }) });
  renderPage();
  const total = await cellOf("Total");
  expect(total.getByText("−€1,500.00").closest(".text-danger")).not.toBeNull();
});

test("what has no exchange rate is named behind the Total's ⓘ", async () => {
  serve({
    netWorth: netWorthFixture({
      left_out: [
        { name: "Beach hut", currency: "THB" },
        { name: "Savings", currency: "ARS" },
      ],
    }),
  });
  renderPage();
  const total = await cellOf("Total");
  const tip = total.getByRole("button", { name: "2 left out" });
  expect(tip).toHaveAccessibleDescription(
    "No exchange rate: Beach hut (THB) Savings (ARS) Not counted",
  );
  // Nothing on Liquid: the Total's tip covers both.
  const liquid = await cellOf("Liquid");
  expect(liquid.queryByRole("button")).not.toBeInTheDocument();
});

test("past five left out, the tip counts the rest", async () => {
  serve({
    netWorth: netWorthFixture({
      left_out: ["A", "B", "C", "D", "E", "F", "G"].map((n) => ({
        name: `Thing ${n}`,
        currency: "THB",
      })),
    }),
  });
  renderPage();
  const total = await cellOf("Total");
  const tip = total.getByRole("button", { name: "7 left out" });
  expect(tip).toHaveAccessibleDescription(
    /Thing E \(THB\) \+2 more Not counted$/,
  );
  expect(tip).not.toHaveAccessibleDescription(/Thing F/);
});

test("Liquid says what it holds: things quick to sell once any item counts", async () => {
  serve();
  renderPage();
  expect(
    (await cellOf("Liquid")).getByText("Cash and investments"),
  ).toBeInTheDocument();
});

test("Liquid names things quick to sell when an item counts as liquid", async () => {
  serve({ items: [itemFixture({ liquid: true, kind: "other_asset" })] });
  renderPage();
  expect(
    await (
      await cellOf("Liquid")
    ).findByText("Cash, investments and liquid assets"),
  ).toBeInTheDocument();
});

test("the split names each part with its badge, % and amount, and links nowhere", async () => {
  serve();
  renderPage();
  const split = within(await screen.findByRole("region", { name: "Split" }));
  await split.findByText("Assets");
  // The donut is a chart, like Investments': it links nowhere.
  expect(split.queryAllByRole("link")).toEqual([]);
  const rows = split.getAllByRole("listitem");
  expect(rows.map((li) => li.textContent)).toEqual([
    "Cash10%€45,210.00",
    "Investments12%€53,555.43",
    "Assets78%€350,000.00",
    "Debts−€36,420.00",
  ]);
  const icon = (li: HTMLElement) =>
    [...li.querySelector("svg")!.classList].find((c) =>
      c.startsWith("lucide-"),
    );
  expect(rows.map(icon)).toEqual([
    "lucide-landmark",
    "lucide-trending-up",
    "lucide-house",
    "lucide-hand-coins",
  ]);
  // The parts' badges take their slices' tints; Debts, no slice, is neutral.
  expect(rows[0]!.querySelector("svg")!.parentElement).toHaveClass(
    "bg-chart-2/20",
  );
  expect(rows[1]!.querySelector("svg")!.parentElement).toHaveClass(
    "bg-chart-5/20",
  );
  expect(rows[2]!.querySelector("svg")!.parentElement).toHaveClass(
    "bg-chart-6/20",
  );
  expect(rows[3]!.querySelector("svg")!.parentElement).toHaveClass("bg-border");
  // No slice carries a title of its own: the legend says it all.
  expect(
    screen.getByRole("region", { name: "Split" }).querySelectorAll("svg title"),
  ).toHaveLength(0);
});

test("hovering a part dims the others and shows its badge in the centre", async () => {
  serve();
  renderPage();
  const region = await screen.findByRole("region", { name: "Split" });
  const split = within(region);
  await split.findByText("Assets");
  const centre = split.getByTestId("donut-centre");
  expect(centre).toHaveClass("opacity-0");
  const user = userEvent.setup();
  await user.hover(split.getAllByRole("listitem")[2]!);
  expect(centre).toHaveClass("opacity-100");
  expect(centre.querySelector("svg.lucide-house")).not.toBeNull();
  // The ring: the drawing beside the centre.
  const paths = [...centre.previousElementSibling!.querySelectorAll("path")];
  expect(paths.map((p) => p.classList.contains("opacity-35"))).toEqual([
    true,
    true,
    false,
  ]);
  // Debts is no slice: hovering it changes nothing.
  await user.unhover(split.getAllByRole("listitem")[2]!);
  await user.hover(split.getAllByRole("listitem")[3]!);
  expect(centre).toHaveClass("opacity-0");
});

test("a part at zero or below is listed after the slices, with Debts under a rule", async () => {
  serve({
    netWorth: netWorthFixture({ cash: "-500.0000", owned: "0.0000" }),
    items: [itemFixture({ value: "0.0000" })],
  });
  renderPage();
  const split = within(await screen.findByRole("region", { name: "Split" }));
  await split.findByText("Assets");
  const rows = split.getAllByRole("listitem");
  expect(rows.map((li) => li.textContent)).toEqual([
    "Investments100%€53,555.43",
    "Cash−€500.00",
    "Assets€0.00",
    "Debts−€36,420.00",
  ]);
  // One slice: no ring, the legend alone.
  expect(split.queryByTestId("donut-centre")).toBeNull();
  expect(rows[3]).toHaveClass("border-t");
  expect(rows[1]).not.toHaveClass("border-t");
  // No slice in the ring, so no slice's tint: neutral badges, as Debts'.
  const badge = (li: HTMLElement) => li.querySelector("svg")!.parentElement;
  expect(badge(rows[1]!)).toHaveClass("bg-border");
  expect(badge(rows[2]!)).toHaveClass("bg-border");
  expect(badge(rows[1]!)).not.toHaveClass("bg-chart-2/20");
});

test("with no slice at all, Debts alone keeps the legend's two figure columns", async () => {
  serve({
    netWorth: netWorthFixture({
      cash: "0.0000",
      investments: "0.0000",
      owned: "0.0000",
    }),
    items: [
      itemFixture({
        id: "item-loan",
        name: "Bank loan",
        kind: "loan",
        side: "owed",
        value: "36420.0000",
      }),
    ],
  });
  renderPage();
  const split = within(await screen.findByRole("region", { name: "Split" }));
  await split.findByText("Debts");
  const legend = split.getByRole("list");
  expect(legend).toHaveClass("grid-cols-[auto_auto_minmax(0,1fr)_auto_auto]");
  const rows = split.getAllByRole("listitem");
  expect(rows.map((li) => li.textContent)).toEqual(["Debts−€36,420.00"]);
  // Swatch spacer, badge, name, an empty % and the amount: the template's five columns.
  expect(rows[0]!.children).toHaveLength(5);
  expect(split.queryByTestId("donut-centre")).toBeNull();
});

test("under Hide amounts the split's amounts are hidden, its % shown", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    serve();
    renderPage();
    const split = within(await screen.findByRole("region", { name: "Split" }));
    await split.findByText("Assets");
    const rows = split.getAllByRole("listitem");
    const row = within(rows[0]!);
    expect(row.getByText("€45,210.00")).toHaveClass("blur-[0.4em]");
    expect(row.getByText("hidden")).toHaveClass("sr-only");
    expect(row.getByText("10%")).not.toHaveClass("blur-[0.4em]");
  } finally {
    localStorage.removeItem("finpanel.hideAmounts");
  }
});

test("a part with nothing in it has no row; debts show while a debt exists", async () => {
  serve({
    netWorth: netWorthFixture({ investments: "0.0000", owed: "0.0000" }),
    items: [
      itemFixture(),
      itemFixture({
        id: "item-loan",
        name: "Bank loan",
        kind: "loan",
        side: "owed",
        value: "0.0000",
      }),
    ],
  });
  renderPage();
  const split = within(await screen.findByRole("region", { name: "Split" }));
  expect(
    await split.findByText(exactly("Debts€0.00"), { selector: "li" }),
  ).toBeInTheDocument();
  expect(split.queryByText("Investments")).not.toBeInTheDocument();
});

test("an empty household shows the figures' empty state and no chart", async () => {
  serve({ netWorth: emptyNetWorth(), history: [], items: [] });
  renderPage();
  const total = await cellOf("Total");
  expect(total.getByText("—")).toBeInTheDocument();
  expect(total.getByText("Nothing counted yet")).toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "History" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Split" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

test("the history chart shows once there are figures", async () => {
  serve();
  renderPage();
  const history = within(
    await screen.findByRole("region", { name: "History" }),
  );
  expect(
    await history.findByRole("table", { name: "Net worth at each month end" }),
  ).toBeInTheDocument();
});

test("a first load that fails says why in place of the figures", async () => {
  server.use(
    http.get("/api/v1/networth", () => problem(500, "internal", "Boom")),
  );
  renderPage();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Net worth figures" }),
  ).not.toBeInTheDocument();
});

test("the things owned and owed come after the split, their ⓘ from the figures' left out", async () => {
  serve({
    netWorth: netWorthFixture({
      left_out: [{ name: "Beach hut", currency: "THB" }],
    }),
    items: [
      itemFixture(),
      itemFixture({ id: "item-hut", name: "Beach hut", currency: "THB" }),
    ],
  });
  renderPage();
  const items = await screen.findByRole("region", {
    name: "Assets and debts",
  });
  const split = await screen.findByRole("region", { name: "Split" });
  // In the page's order: the split, then the things owned and owed.
  expect(
    split.compareDocumentPosition(items) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const hut = within(
    (await within(items).findByText("Beach hut", { selector: "li *" })).closest(
      "li",
    )!,
  );
  expect(hut.getByRole("button", { name: "Not counted" })).toBeInTheDocument();
});

test("an empty household still offers to add things owned and owed", async () => {
  serve({ netWorth: emptyNetWorth(), history: [], items: [] });
  renderPage();
  const items = within(
    await screen.findByRole("region", { name: "Assets and debts" }),
  );
  expect(await items.findByText("No assets or debts yet")).toBeInTheDocument();
  expect(items.getByRole("button", { name: "Add" })).toBeInTheDocument();
});
