import type { UtilitiesOut, UtilityMonthOut, UtilityOut } from "./api";

// Invented utilities, units and figures only. Decimals stay strings, as the API sends them.

/** One month with nothing in it: no reading, no Paid. */
export function monthFixture(
  month: string,
  overrides: Partial<UtilityMonthOut> = {},
): UtilityMonthOut {
  return {
    month,
    consumption: null,
    consumption_source: null,
    paid: null,
    paid_source: null,
    per_unit: null,
    consumption_changes: null,
    per_unit_changes: null,
    ...overrides,
  };
}

/** The year's twelve months, empty unless `months` says otherwise ("MM" → overrides). */
export function yearMonths(
  year: number,
  months: Record<string, Partial<UtilityMonthOut>> = {},
): UtilityMonthOut[] {
  return Array.from({ length: 12 }, (_, i) => {
    const mm = String(i + 1).padStart(2, "0");
    return monthFixture(`${year}-${mm}`, months[mm] ?? {});
  });
}

export function utilityFixture(
  overrides: Partial<UtilityOut> = {},
): UtilityOut {
  return {
    category_id: "0192f000-0000-7000-8000-000000000001",
    name: "Power",
    emoji: "⚡",
    unit: "kWh",
    months: yearMonths(2026),
    total_consumption: null,
    average_consumption: null,
    total_paid: null,
    average_paid: null,
    average_per_unit: null,
    ...overrides,
  };
}

export const WATER_ID = "0192f000-0000-7000-8000-000000000002";
export const HEATING_ID = "0192f000-0000-7000-8000-000000000003";

export function utilitiesFixture(
  overrides: Partial<UtilitiesOut> = {},
): UtilitiesOut {
  return {
    currency: "EUR",
    year: 2026,
    years: [2025, 2026],
    current_month: "2026-10",
    utilities: [utilityFixture()],
    ...overrides,
  };
}

/** Power in 2026 with readings, a live Paid, an imported Paid and a sheet Paid. */
export function powerWithFigures(): UtilityOut {
  return utilityFixture({
    months: yearMonths(2026, {
      "01": {
        consumption: "412.0000",
        consumption_source: "typed",
        paid: "96.3000",
        paid_source: "expenses_imported",
        per_unit: "0.2337",
      },
      "02": {
        consumption: "1412.5000",
        consumption_source: "import",
        paid: "61.2000",
        paid_source: "sheet",
        per_unit: "0.0433",
      },
      "03": {
        consumption: "312.0000",
        consumption_source: "typed",
        paid: "68.4000",
        paid_source: "expenses_live",
        per_unit: "0.2192",
      },
      "10": { paid: "40.1000", paid_source: "expenses_live" },
    }),
    total_consumption: "2136.5000",
    average_consumption: "712.1667",
    total_paid: "266.0000",
    average_paid: "66.5000",
    average_per_unit: "0.1055",
  });
}
