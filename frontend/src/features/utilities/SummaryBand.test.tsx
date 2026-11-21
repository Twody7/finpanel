import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setHideAmounts } from "@/shared/privacy";
import { TestProviders } from "@/test/providers";
import type { UtilityChangesOut, UtilityOut } from "./api";
import { utilityFixture, yearMonths } from "./fixtures";
import { SummaryBand } from "./SummaryBand";

// Invented readings and comparisons.
const changes = (
  pcts: [number | null, number | null, number | null],
  averageMonths = 12,
): UtilityChangesOut => ({
  last_month: {
    base: pcts[0] === null ? null : "289.0000",
    pct: pcts[0],
  },
  last_year: {
    base: pcts[1] === null ? null : "322.0000",
    pct: pcts[1],
  },
  average: { base: pcts[2] === null ? null : "306.0000", pct: pcts[2] },
  average_months: averageMonths,
});

const POWER = utilityFixture({
  months: yearMonths(2026, {
    "01": {
      consumption: "301.0000",
      consumption_changes: changes([4, 1, 0]),
    },
    "03": {
      consumption: "312.0000",
      paid: "68.4000",
      paid_source: "expenses_imported",
      per_unit: "0.2192",
      consumption_changes: changes([8, -3, 2]),
      per_unit_changes: changes([-1, 6, 0], 5),
    },
    "05": {
      consumption: "280.0000",
      consumption_changes: changes([null, -2, 1], 5),
    },
    "10": {
      consumption: "250.0000",
      paid: "40.1000",
      paid_source: "expenses_live",
      per_unit: "0.1604",
      consumption_changes: changes([0, 0, 0]),
      per_unit_changes: changes([0, 0, 0]),
    },
  }),
});

function show(
  opts: {
    utility?: UtilityOut;
    month?: string;
    firstYear?: number;
  } = {},
) {
  const onMonth = vi.fn();
  render(
    <TestProviders>
      <SummaryBand
        utility={opts.utility ?? POWER}
        month={opts.month ?? "2026-03"}
        onMonth={onMonth}
        currency="EUR"
        currentMonth="2026-10"
        firstYear={opts.firstYear ?? 2025}
      />
    </TestProviders>,
  );
  return { onMonth, user: userEvent.setup() };
}

afterEach(() => setHideAmounts(false));

/** A cell of the band, found by its term ("Used", "Per unit"). */
const cell = (term: string | RegExp) =>
  screen.getByText(term, { selector: "dt" }).closest("dl") as HTMLElement;
/** What each comparison shows, the sr-only sentence left out. */
const shown = (dl: HTMLElement) =>
  within(dl)
    .getAllByRole("listitem")
    .map((li) => li.querySelector("[aria-hidden='true']")?.textContent);

test('reads "▲ 8% vs Feb · ▼ 3% vs Mar 2025 · ▲ 2% vs average"', () => {
  show();
  expect(screen.getByRole("region", { name: "Summary" })).toBeInTheDocument();
  const used = cell("Used");
  expect(used).toHaveTextContent("312 kWh");
  expect(shown(used)).toEqual([
    "▲ 8% vs Feb",
    "▼ 3% vs Mar 2025",
    "▲ 2% vs average",
  ]);
  // Screen readers hear a sentence per comparison, not arrows.
  expect(within(used).getByText("Up 8% on February")).toHaveClass("sr-only");
  expect(within(used).getByText("Down 3% on March 2025")).toBeInTheDocument();
  expect(
    within(used).getByText("Up 2% on the average of 12 months"),
  ).toBeInTheDocument();
  const perUnit = cell("Per unit");
  expect(perUnit).toHaveTextContent("€0.2192 per kWh");
});

test('fewer than 12 months reads "vs avg of 5 months"', () => {
  show();
  expect(shown(cell("Per unit"))).toEqual([
    "▼ 1% vs Feb",
    "▲ 6% vs Mar 2025",
    "= 0% vs avg of 5 months",
  ]);
  expect(
    within(cell("Per unit")).getByText("Same as the average of 5 months"),
  ).toBeInTheDocument();
});

test('missing base keeps "— vs Apr"', () => {
  show({ month: "2026-05" });
  expect(shown(cell("Used"))).toEqual([
    "— vs Apr",
    "▼ 2% vs May 2025",
    "▲ 1% vs avg of 5 months",
  ]);
});

test("= 0% for no change", () => {
  show({ month: "2026-10" });
  expect(shown(cell("Used"))).toEqual([
    "= 0% vs Sept", // en-GB's own short name for September
    "= 0% vs Oct 2025",
    "= 0% vs average",
  ]);
});

test("no colour classes text-success/text-danger anywhere in the band", () => {
  show();
  const band = screen.getByRole("region", { name: "Summary" });
  expect(band.innerHTML).not.toMatch(/text-success|text-danger/);
});

test('no reading shows — and "Type it in By month"', () => {
  show({ month: "2026-04" });
  const used = cell("Used");
  expect(used).toHaveTextContent("—");
  expect(within(used).queryByRole("listitem")).toBeNull();
  expect(within(used).getByText("Type it in By month")).toBeInTheDocument();
});

test('no per unit shows "Needs Used and Paid"', () => {
  show({ month: "2026-01" });
  const perUnit = cell("Per unit");
  expect(perUnit).toHaveTextContent("—");
  expect(within(perUnit).getByText("Needs Used and Paid")).toBeInTheDocument();
  expect(within(perUnit).queryByRole("listitem")).toBeNull();
});

test("Hide amounts blurs the per-unit value and its percentages, not Used", () => {
  setHideAmounts(true);
  show();
  const perUnit = cell("Per unit");
  const used = cell("Used");
  // The value and the three "▲ n%" parts are blurred; their labels stay readable.
  expect(perUnit.querySelectorAll("[class*='blur-']")).toHaveLength(4);
  expect(within(perUnit).getByText("€0.2192")).toHaveClass("blur-[0.4em]");
  expect(within(perUnit).getByText(/vs Feb/)).not.toHaveClass("blur-[0.4em]");
  // Nor do screen readers hear the hidden figure.
  expect(perUnit).not.toHaveTextContent("Down 1%");
  expect(used.querySelectorAll("[class*='blur-']")).toHaveLength(0);
  expect(used).toHaveTextContent("Up 8% on February");
});

test('"Per unit · so far" in the current month while Paid is live', () => {
  show({ month: "2026-10" });
  expect(cell("Per unit · so far")).toHaveTextContent("€0.1604");
  expect(screen.queryByText("Per unit", { selector: "dt" })).toBeNull();
});

test("a past month's Per unit is not so far", () => {
  show({ month: "2026-03" });
  expect(screen.queryByText("Per unit · so far")).toBeNull();
});

test("stepping back from January moves to December of the previous year", async () => {
  const { onMonth, user } = show({ month: "2026-01" });
  const switcher = screen.getByRole("group", { name: "Month" });
  expect(within(switcher).getByText("January 2026")).toBeInTheDocument();
  await user.click(
    within(switcher).getByRole("button", { name: "Previous month" }),
  );
  expect(onMonth).toHaveBeenCalledWith("2025-12");
});

test("the first year's January can't step back", () => {
  show({ month: "2025-01", firstYear: 2025 });
  expect(screen.getByRole("button", { name: "Previous month" })).toBeDisabled();
});

test("the current month can't step on", () => {
  show({ month: "2026-10" });
  expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
});
