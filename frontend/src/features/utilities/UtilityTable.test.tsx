import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setHideAmounts } from "@/shared/privacy";
import { TestProviders } from "@/test/providers";
import type { UtilityOut } from "./api";
import { powerWithFigures, utilityFixture, yearMonths } from "./fixtures";
import { ACROSS_MIN_REM, WIDE_TIER_QUERY, WIDE_TIER_REM } from "./across";
import { UtilityTable } from "./UtilityTable";

const POWER = powerWithFigures();

function show(
  opts: {
    utility?: UtilityOut;
    layout?: "across" | "down";
    year?: number;
    month?: string;
    covered?: string[];
    onMonth?: (m: string) => void;
  } = {},
) {
  const onMonth = opts.onMonth ?? vi.fn();
  render(
    <TestProviders>
      <UtilityTable
        utility={opts.utility ?? POWER}
        year={opts.year ?? 2026}
        currency="EUR"
        currentMonth="2026-10"
        month={opts.month ?? "2026-03"}
        onMonth={onMonth}
        layout={opts.layout ?? "across"}
        covered={new Set(opts.covered ?? [])}
        actions={<button type="button">Import</button>}
      />
    </TestProviders>,
  );
  return { onMonth, user: userEvent.setup() };
}

afterEach(() => setHideAmounts(false));

const table = () => screen.getByRole("table", { name: "By month, 2026" });
const rowOf = (label: string) =>
  within(table())
    .getAllByRole("row")
    .find((r) =>
      within(r).queryByRole("rowheader")?.textContent?.startsWith(label),
    )!;

test("across: months, Total, Average; Used/Paid/Per unit rows with the unit on a second line", () => {
  show();
  expect(
    screen.getByRole("heading", { level: 2, name: "By month" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
  const heads = within(table())
    .getAllByRole("columnheader")
    .map((h) => h.textContent);
  // The corner over the row labels is a plain cell, not a header with no name.
  expect(heads).toEqual([
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    // en-GB's own short name for September.
    "Sept",
    // The running month's Paid is still coming in from Expenses.
    "Octso far",
    "Nov",
    "Dec",
    "Total",
    "Average",
  ]);
  const labels = within(table())
    .getAllByRole("rowheader")
    .map((h) => h.textContent);
  expect(labels).toEqual(["UsedkWh", "Paid", "Per unit€ per kWh"]);
  const used = within(table()).getByRole("rowheader", { name: /Used/ });
  expect(within(used).getByText("kWh")).toHaveClass("text-text-muted");
  // Totals and averages close each row.
  const usedCells = within(rowOf("Used")).getAllByRole("cell");
  expect(usedCells.at(-2)).toHaveTextContent("2,136.5");
  // At the readings' precision (one decimal), rounded: never 712.1667.
  expect(usedCells.at(-1)).toHaveTextContent(/^712\.2$/);
  const paidCells = within(rowOf("Paid")).getAllByRole("cell");
  expect(paidCells.at(-2)).toHaveTextContent("€266.00");
  expect(paidCells.at(-1)).toHaveTextContent("€66.50");
  const perUnitCells = within(rowOf("Per unit")).getAllByRole("cell");
  expect(perUnitCells.at(-2)).toHaveTextContent("");
  expect(perUnitCells.at(-1)).toHaveTextContent("€0.1055");
});

test("Total and Average consumption at the year's readings' precision, rounded", () => {
  const months = (readings: Record<string, string>) =>
    yearMonths(
      2026,
      Object.fromEntries(
        Object.entries(readings).map(([mm, v]) => [
          mm,
          { consumption: v, consumption_source: "typed" as const },
        ]),
      ),
    );
  // Tenths: the average shows one decimal, rounded up, the total keeps its one.
  show({
    layout: "down",
    utility: utilityFixture({
      months: months({ "01": "240.5000", "02": "251.4000", "03": "246.0000" }),
      total_consumption: "737.9000",
      average_consumption: "245.9909",
    }),
  });
  const foot = (label: string) =>
    within(rowOf(label)).getAllByRole("cell")[0]!.textContent;
  expect(foot("Total")).toBe("737.9");
  expect(foot("Average")).toBe("246.0");
});

test("whole readings give whole totals", () => {
  show({
    utility: utilityFixture({
      months: yearMonths(2026, {
        "01": { consumption: "312.0000", consumption_source: "typed" },
        "02": { consumption: "288.0000", consumption_source: "typed" },
      }),
      total_consumption: "600.0000",
      average_consumption: "256.3250",
    }),
  });
  const usedCells = within(rowOf("Used")).getAllByRole("cell");
  expect(usedCells.at(-2)).toHaveTextContent(/^600$/);
  expect(usedCells.at(-1)).toHaveTextContent(/^256$/);
});

test("across: a month's header and cells are centred, under its bar; totals right-aligned", () => {
  show();
  const march = within(table()).getByRole("columnheader", { name: /Mar/ });
  expect(march).toHaveClass("text-center");
  const usedCells = within(rowOf("Used")).getAllByRole("cell");
  expect(usedCells[2]).toHaveClass("text-center");
  expect(usedCells.at(-1)).toHaveClass("text-right");
  // The reading in its box too, like Paid and Per unit under it.
  expect(within(usedCells[2]!).getByRole("textbox")).toHaveClass("text-center");
});

test("down: a reading sits right in its box, down the column", () => {
  show({ layout: "down" });
  expect(within(rowOf("Mar")).getByRole("textbox")).toHaveClass("text-right");
});

test("across: a row with nothing shows a muted dash in Total and Average", () => {
  show({ utility: utilityFixture() });
  const usedCells = within(rowOf("Used")).getAllByRole("cell");
  expect(usedCells.at(-2)).toHaveTextContent("—");
  expect(usedCells.at(-1)).toHaveTextContent("—");
});

test("down: future months of the current year left out", () => {
  show({ layout: "down" });
  const heads = within(table())
    .getAllByRole("columnheader")
    .map((h) => h.textContent);
  expect(heads).toEqual(["Month", "UsedkWh", "Paid", "Per unit€ per kWh"]);
  const months = within(table())
    .getAllByRole("rowheader")
    .map((h) => h.textContent);
  expect(months).toEqual([
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    // en-GB's own short name for September.
    "Sept",
    "Octso far",
    "Total",
    "Average",
  ]);
  expect(
    screen.queryByRole("textbox", { name: "Used in November 2026, kWh" }),
  ).not.toBeInTheDocument();
});

test("down: a past year shows all twelve months", () => {
  const past = utilityFixture({ months: yearMonths(2025) });
  render(
    <TestProviders>
      <UtilityTable
        utility={past}
        year={2025}
        currency="EUR"
        currentMonth="2026-10"
        month="2025-12"
        onMonth={() => {}}
        layout="down"
        covered={new Set()}
      />
    </TestProviders>,
  );
  const rows = within(screen.getByRole("table", { name: "By month, 2025" }))
    .getAllByRole("rowheader")
    .map((h) => h.textContent);
  expect(rows).toHaveLength(14);
  expect(rows.at(11)).toBe("Dec");
});

test("Per unit has 4 decimals", () => {
  show();
  const cells = within(rowOf("Per unit")).getAllByRole("cell");
  expect(cells[2]).toHaveTextContent("€0.2192");
  expect(cells[1]).toHaveTextContent("€0.0433");
  // A month with no Per unit says so with a dash; a future month is blank.
  expect(cells[3]).toHaveTextContent("—");
  expect(cells[10]).toHaveTextContent("");
});

test("Paid from Expenses links to /expenses/transactions?month=…&view=all&category=…", () => {
  show();
  const link = screen.getByRole("link", {
    name: "Paid in March 2026: €68.40, open in Expenses",
  });
  expect(link).toHaveAttribute(
    "href",
    `/expenses/transactions?month=2026-03&view=all&category=${POWER.category_id}`,
  );
  expect(link).toHaveTextContent("€68.40");
});

test("an imported month links to the month", () => {
  show();
  expect(
    screen.getByRole("link", {
      name: "Paid in January 2026: €96.30, open in Expenses",
    }),
  ).toHaveAttribute("href", "/expenses/transactions?month=2026-01");
});

test("a sheet amount has the sheet mark, no link, and the legend line shows", () => {
  show();
  const cell = within(rowOf("Paid")).getAllByRole("cell")[1]!;
  expect(cell).toHaveTextContent("€61.20");
  expect(within(cell).queryByRole("link")).not.toBeInTheDocument();
  expect(within(cell).getByText("from your sheet")).toHaveClass("sr-only");
  expect(cell.querySelector("svg.lucide-file-spreadsheet")).not.toBeNull();
  expect(
    screen.getByText("From your sheet: months Expenses doesn't have"),
  ).toBeInTheDocument();
});

test("no sheet amount, no legend line", () => {
  show({ utility: utilityFixture() });
  expect(
    screen.queryByText("From your sheet: months Expenses doesn't have"),
  ).not.toBeInTheDocument();
});

test("a covered month with nothing shows — with the tip", () => {
  show({ covered: ["2026-04"] });
  const cells = within(rowOf("Paid")).getAllByRole("cell");
  const tip = within(cells[3]!).getByRole("button", { name: "—" });
  expect(tip).toHaveAccessibleDescription(
    "Nothing categorised as Power in Apr yet",
  );
  // A month Expenses doesn't cover is a plain dash.
  expect(cells[4]).toHaveTextContent("—");
  expect(within(cells[4]!).queryByRole("button")).not.toBeInTheDocument();
  // A month to come is blank.
  expect(cells[10]).toHaveTextContent("");
});

test("month headers are buttons that set month in the URL, pressed on M; future months are plain text", async () => {
  const { onMonth, user } = show({ month: "2026-03" });
  const march = screen.getByRole("button", { name: "Compare March 2026" });
  expect(march).toHaveAttribute("aria-pressed", "true");
  expect(march).toHaveTextContent("Mar");
  expect(march.closest("th")).toHaveAttribute("aria-current", "date");
  const may = screen.getByRole("button", { name: "Compare May 2026" });
  expect(may).toHaveAttribute("aria-pressed", "false");
  expect(
    screen.getByRole("button", { name: "Compare October 2026" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Compare November 2026" }),
  ).not.toBeInTheDocument();
  expect(
    within(table()).getByRole("columnheader", { name: "Nov" }),
  ).toHaveClass("text-text-muted/60");
  await user.click(may);
  expect(onMonth).toHaveBeenCalledWith("2026-05");
});

test("down: the month cell is the button, and M's row is marked", () => {
  show({ layout: "down", month: "2026-02" });
  const feb = screen.getByRole("button", { name: "Compare February 2026" });
  expect(feb).toHaveAttribute("aria-pressed", "true");
  const head = feb.closest("th")!;
  expect(head).toHaveAttribute("aria-current", "date");
  expect(head.closest("tr")!.className).toContain("shadow-[inset_3px_0_0");
});

test("Hide amounts blurs Paid and Per unit, not Used", () => {
  setHideAmounts(true);
  show();
  // Blurred and hidden from screen readers, which hear "hidden" instead.
  expect(screen.getByText("€68.40")).toHaveAttribute("aria-hidden", "true");
  expect(screen.getByText("€68.40")).toHaveClass("blur-[0.4em]");
  expect(
    screen.getByRole("link", {
      name: "Paid in March 2026: hidden, open in Expenses",
    }),
  ).toBeInTheDocument();
  const paid = within(rowOf("Paid")).getAllByRole("cell");
  expect(within(paid[2]!).getByText("hidden")).toHaveClass("sr-only");
  expect(within(paid.at(-2)!).getByText("hidden")).toHaveClass("sr-only");
  const perUnit = within(rowOf("Per unit")).getAllByRole("cell");
  expect(within(perUnit[2]!).getByText("hidden")).toHaveClass("sr-only");
  expect(within(perUnit.at(-1)!).getByText("hidden")).toHaveClass("sr-only");
  // Consumption is not money.
  expect(
    screen.getByRole("textbox", { name: "Used in March 2026, kWh" }),
  ).toHaveValue("312");
  expect(within(rowOf("Used")).getAllByRole("cell").at(-2)).toHaveTextContent(
    "2,136.5",
  );
});

test("a utility with no unit has the Paid row only", () => {
  show({ utility: utilityFixture({ unit: null }) });
  const labels = within(table())
    .getAllByRole("rowheader")
    .map((h) => h.textContent);
  expect(labels).toEqual(["Paid"]);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

test("months go across only where every month gets 84px", () => {
  // 6.25 + 6 + 7.25rem fixed, then twelve months of 5.25rem (84px).
  expect(ACROSS_MIN_REM).toBe(82.5);
  // Plus the card's borders and PAGE's md padding: 85.625rem, rounded up to whole rem.
  expect(WIDE_TIER_REM).toBe(86);
  expect(WIDE_TIER_QUERY).toBe("(min-width: 1440px)");
  show();
  // Narrower than that, the wrapper scrolls rather than letting cells spill.
  expect(table().style.minWidth).toBe("82.5rem");
  expect(table().parentElement).toHaveClass("overflow-x-auto");
});
