import { useCallback, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FileSpreadsheet } from "lucide-react";
import { monthLabel } from "@/features/expenses/month";
import { monthName } from "@/features/expenses/overview/labels";
import { useLocale } from "@/features/household/useLocale";
import { currencySymbol, displayLocale, formatMoney } from "@/shared/format";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { FieldError } from "@/shared/ui/field";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { UtilityMonthOut, UtilityOut } from "./api";
import { MonthButton } from "./MonthButton";
import { DASH, PaidCell } from "./PaidCell";
import { formatQuantity } from "./quantity";
import { UsedInput } from "./UsedInput";

/**
 * The months-across table's fixed columns (UX §3.1), the card's inset included: the label
 * column is 5rem past the inset, Total 6rem, Average 6rem plus the inset. The wide tier's
 * chart copies them (§5.3), so each month's bar sits over its column.
 */
export const ACROSS_COLUMNS = {
  label: "w-24 sm:w-[6.25rem]",
  total: "w-24",
  average: "w-28 sm:w-[7.25rem]",
} as const;

/** The same fixed columns in px, from sm up (the wide tier is always past sm). Keep in step. */
const ACROSS_FIXED_PX = { label: 100, total: 96, average: 116 } as const;
/** A month's narrowest column: a 4-digit bill ("€1,094.25", 71px) plus `px-1.5` and 1px. */
const MONTH_MIN_PX = 84;
/** The across table never gets narrower: below it, its wrapper scrolls instead of cells spilling. */
export const ACROSS_MIN_PX =
  ACROSS_FIXED_PX.label +
  ACROSS_FIXED_PX.total +
  ACROSS_FIXED_PX.average +
  12 * MONTH_MIN_PX;
/** PAGE's side padding at md (px-6 twice; 2xl's wider padding only starts above this tier). */
const PAGE_PADDING_PX = 48;
const CARD_BORDERS_PX = 2;
/**
 * The page column (`<main>`, PAGE's padding included) from which months go across: every
 * month gets MONTH_MIN_PX. Below it the split tier applies.
 */
export const WIDE_TIER_REM = Math.ceil(
  (ACROSS_MIN_PX + CARD_BORDERS_PX + PAGE_PADDING_PX) / 16,
);
/** Where nothing measures `<main>`: the viewport that gives that column beside the 64px rail. */
export const WIDE_TIER_QUERY = `(min-width: ${WIDE_TIER_REM * 16 + 64}px)`;

const SELECTED_COLUMN = "bg-surface-subtle";
const SELECTED_HEAD = "shadow-[inset_0_2px_0_rgb(var(--primary))]";
const SELECTED_ROW =
  "bg-surface-subtle shadow-[inset_3px_0_0_rgb(var(--primary))]";
const CELL =
  "px-1.5 py-2 text-right align-middle tabular-nums whitespace-nowrap";
const INSET_START = "pl-4 sm:pl-5";
const INSET_END = "pr-4 sm:pr-5";

type Props = {
  utility: UtilityOut;
  year: number;
  currency: string;
  /** The running month, "YYYY-MM": later months have no input and no figures. */
  currentMonth: string;
  /** The summary's month, marked in its column or row. */
  month: string;
  onMonth: (month: string) => void;
  /** Months across (the wide tier) or down (split and narrow). */
  layout: "across" | "down";
  /** The months Expenses has entries or an import for. */
  covered: ReadonlySet<string>;
  /** The header's right side: Import. */
  actions?: ReactNode;
};

/**
 * "By month" (UX §3): a utility's year, the reading typed per month, Paid as Expenses (or
 * the sheet) has it, and Per unit, with Total and Average. Without a unit only Paid shows.
 * Under the table, the sheet legend and the readings' errors; a polite line says what saved.
 */
export function UtilityTable(props: Props) {
  const { utility, year, currency, actions, layout } = props;
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const headingId = useId();
  const errorBase = useId();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState("");
  const hasUnit = utility.unit !== null;
  const unit = utility.unit ?? "";

  const setError = useCallback((month: string, message: string | null) => {
    setErrors((prev) => {
      if (message === null) {
        if (!(month in prev)) return prev;
        const next = { ...prev };
        delete next[month];
        return next;
      }
      return { ...prev, [month]: message };
    });
  }, []);

  const money = (amount: string, perUnit = false) => (
    <Sensitive>
      {formatMoney(
        amount,
        currency,
        locale,
        perUnit ? { minimumFractionDigits: 4, maximumFractionDigits: 4 } : {},
      )}
    </Sensitive>
  );
  const quantity = (v: string | null) =>
    v === null ? DASH : formatQuantity(v, locale);
  const amount = (v: string | null, perUnit = false) =>
    v === null ? DASH : money(v, perUnit);

  const cells: Cells = {
    future: (m) => m.month > props.currentMonth,
    // The running month's Paid keeps coming in from Expenses: it reads "so far".
    soFar: (m) =>
      m.month === props.currentMonth &&
      m.paid_source !== "sheet" &&
      m.paid_source !== "expenses_imported",
    short: (m) => monthName(m.month, vocab, "short"),
    head: (m) => {
      const short = monthName(m.month, vocab, "short");
      return hasUnit ? (
        <MonthButton
          short={short}
          long={monthLabel(m.month, vocab)}
          pressed={m.month === props.month}
          onClick={() => props.onMonth(m.month)}
        />
      ) : (
        <span className="text-sm font-medium tabular-nums">{short}</span>
      );
    },
    used: (m) => (
      <UsedInput
        categoryId={utility.category_id}
        month={m.month}
        value={m.consumption}
        label={t("utilities.input.label", {
          month: monthLabel(m.month, vocab),
          unit,
        })}
        invalid={m.month in errors}
        errorId={`${errorBase}-${m.month}`}
        onError={(message) => setError(m.month, message)}
        onSaved={() => {
          setError(m.month, null);
          setSaved(
            t("utilities.input.saved", { month: monthName(m.month, vocab) }),
          );
        }}
        layout={layout}
      />
    ),
    paid: (m) => (
      <PaidCell
        month={m}
        categoryId={utility.category_id}
        name={utility.name}
        currency={currency}
        covered={props.covered.has(m.month)}
        future={cells.future(m)}
      />
    ),
    perUnit: (m) => amount(m.per_unit, true),
    totals: {
      used: [
        quantity(utility.total_consumption),
        quantity(utility.average_consumption),
      ],
      paid: [amount(utility.total_paid), amount(utility.average_paid)],
      perUnit: [null, amount(utility.average_per_unit, true)],
    },
  };
  const labels = {
    used: <RowLabel title={t("utilities.table.used")} sub={unit} />,
    paid: <RowLabel title={t("utilities.table.paid")} />,
    perUnit: (
      <RowLabel
        title={t("utilities.table.perUnit")}
        sub={t("utilities.table.perUnitSub", {
          currency: currencySymbol(currency, locale),
          unit,
        })}
      />
    ),
  };
  const shared = { ...props, hasUnit, cells, labels };
  const sheetLegend = utility.months.some((m) => m.paid_source === "sheet");
  const errorMonths = utility.months.filter((m) => m.month in errors);

  return (
    <section aria-labelledby={headingId} className={`${CARD} pb-2`}>
      <SectionHeader
        titleId={headingId}
        title={t("utilities.table.title")}
        actions={actions}
        className="px-4 pb-3 pt-4 sm:px-5 sm:pt-5"
      />
      {layout === "across" ? (
        <AcrossTable {...shared} label={t("utilities.table.label", { year })} />
      ) : (
        <DownTable {...shared} label={t("utilities.table.label", { year })} />
      )}
      <div className="flex min-h-5 flex-col gap-1 px-4 pt-2 text-xs text-text-muted sm:px-5">
        {sheetLegend && (
          <p className="inline-flex items-center gap-1">
            <FileSpreadsheet aria-hidden="true" className="h-3 w-3 shrink-0" />
            {t("utilities.paid.sheetLegend")}
          </p>
        )}
        {errorMonths.map((m) => (
          <FieldError key={m.month} id={`${errorBase}-${m.month}`}>
            {t("utilities.input.error", {
              month: monthName(m.month, vocab, "short"),
              message: errors[m.month],
            })}
          </FieldError>
        ))}
      </div>
      <p role="status" className="sr-only">
        {saved}
      </p>
    </section>
  );
}

type Cell = (m: UtilityMonthOut) => ReactNode;
type Cells = {
  future: (m: UtilityMonthOut) => boolean;
  soFar: (m: UtilityMonthOut) => boolean;
  /** "Mar". */
  short: (m: UtilityMonthOut) => string;
  /** A past or current month's header: the button picking the summary's month. */
  head: Cell;
  used: Cell;
  paid: Cell;
  perUnit: Cell;
  /** Each row's Total and Average. */
  totals: Record<"used" | "paid" | "perUnit", [ReactNode, ReactNode]>;
};
type TableProps = Props & {
  hasUnit: boolean;
  cells: Cells;
  labels: Record<"used" | "paid" | "perUnit", ReactNode>;
  label: string;
};

/** A row's or column's name, with the unit (or "€ per kWh") muted on a second line. */
function RowLabel({ title, sub }: { title: string; sub?: string }) {
  return (
    <>
      <span className="block text-sm text-text">{title}</span>
      {sub && (
        <span
          className="block truncate text-xs font-normal text-text-muted"
          title={sub}
        >
          {sub}
        </span>
      )}
    </>
  );
}

function SoFar() {
  const { t } = useTranslation();
  return (
    <span className="block text-xs font-normal text-text-muted">
      {t("utilities.table.soFar")}
    </span>
  );
}

/** The wide tier's table: the twelve months as columns, then Total and Average. */
function AcrossTable({
  utility,
  month,
  hasUnit,
  cells,
  labels,
  label,
}: TableProps) {
  const { t } = useTranslation();
  const rows = (
    [
      hasUnit && (["used", cells.used] as const),
      ["paid", cells.paid] as const,
      hasUnit && (["perUnit", cells.perUnit] as const),
    ] as const
  ).filter((r) => r !== false);
  const sticky = `sticky left-0 z-[1] bg-surface ${INSET_START} pr-1.5 text-left`;
  return (
    // A safety net only: from the wide tier's WIDE_TIER_REM nothing scrolls.
    <div className="overflow-x-auto">
      <table
        aria-label={label}
        className="w-full table-fixed text-sm"
        style={{ minWidth: ACROSS_MIN_PX }}
      >
        <colgroup>
          <col className={ACROSS_COLUMNS.label} />
          {utility.months.map((m) => (
            <col key={m.month} />
          ))}
          <col className={ACROSS_COLUMNS.total} />
          <col className={ACROSS_COLUMNS.average} />
        </colgroup>
        <thead>
          <tr>
            <td className={sticky} />
            {utility.months.map((m) => {
              const selected = hasUnit && m.month === month;
              const future = cells.future(m);
              return (
                <th
                  key={m.month}
                  scope="col"
                  aria-current={selected ? "date" : undefined}
                  className={`px-1.5 pb-2 pt-2 text-right align-top text-xs font-medium whitespace-nowrap ${
                    future ? "text-text-muted/60" : "text-text-muted"
                  } ${selected ? `${SELECTED_COLUMN} ${SELECTED_HEAD}` : ""}`}
                >
                  {future ? (
                    <span className="text-sm tabular-nums">
                      {cells.short(m)}
                    </span>
                  ) : (
                    cells.head(m)
                  )}
                  {cells.soFar(m) && <SoFar />}
                </th>
              );
            })}
            <th
              scope="col"
              className="border-l border-border px-1.5 pb-2 pt-2 text-right align-top text-xs font-medium text-text-muted"
            >
              {t("utilities.table.total")}
            </th>
            <th
              scope="col"
              className={`px-1.5 pb-2 pt-2 text-right align-top text-xs font-medium text-text-muted ${INSET_END}`}
            >
              {t("utilities.table.average")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([key, cell]) => (
            <tr key={key} className="border-t border-border">
              <th scope="row" className={`${sticky} py-2 font-normal`}>
                {labels[key]}
              </th>
              {utility.months.map((m) => (
                <td
                  key={m.month}
                  className={`${CELL} ${hasUnit && m.month === month ? SELECTED_COLUMN : ""}`}
                >
                  {cells.future(m) ? null : cell(m)}
                </td>
              ))}
              <td className={`${CELL} border-l border-border font-medium`}>
                {cells.totals[key][0]}
              </td>
              <td className={`${CELL} ${INSET_END} font-medium`}>
                {cells.totals[key][1]}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The split and narrow tiers' table: a row per month (none still to come), totals below. */
function DownTable({
  utility,
  month,
  hasUnit,
  cells,
  labels,
  label,
}: TableProps) {
  const { t } = useTranslation();
  const shown = utility.months.filter((m) => !cells.future(m));
  const head =
    "px-1.5 pb-2 pt-1 align-bottom text-xs font-medium text-text-muted";
  const footer = (row: 0 | 1) => (
    <tr className={row === 0 ? "border-t border-border-strong" : ""}>
      <th scope="row" className={`${INSET_START} py-2 pr-1.5 text-left`}>
        {t(row === 0 ? "utilities.table.total" : "utilities.table.average")}
      </th>
      {hasUnit && <td className={CELL}>{cells.totals.used[row]}</td>}
      <td className={`${CELL} ${hasUnit ? "" : INSET_END}`}>
        {cells.totals.paid[row]}
      </td>
      {hasUnit && (
        <td className={`${CELL} ${INSET_END}`}>{cells.totals.perUnit[row]}</td>
      )}
    </tr>
  );
  return (
    <table aria-label={label} className="w-full text-sm">
      <thead>
        <tr>
          <th scope="col" className={`${head} ${INSET_START} text-left`}>
            {t("utilities.table.month")}
          </th>
          {hasUnit && (
            <th scope="col" className={`${head} w-[5.75rem] text-right`}>
              {labels.used}
            </th>
          )}
          <th
            scope="col"
            className={`${head} text-right ${hasUnit ? "" : INSET_END}`}
          >
            {labels.paid}
          </th>
          {hasUnit && (
            <th scope="col" className={`${head} ${INSET_END} text-right`}>
              {labels.perUnit}
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {shown.map((m) => {
          const selected = hasUnit && m.month === month;
          return (
            <tr
              key={m.month}
              className={`border-t border-border ${selected ? SELECTED_ROW : ""}`}
            >
              <th
                scope="row"
                aria-current={selected ? "date" : undefined}
                className={`${INSET_START} py-1.5 pr-1.5 text-left align-middle font-normal text-text`}
              >
                {cells.head(m)}
                {cells.soFar(m) && <SoFar />}
              </th>
              {hasUnit && <td className={`${CELL} py-1.5`}>{cells.used(m)}</td>}
              <td className={`${CELL} py-1.5 ${hasUnit ? "" : INSET_END}`}>
                {cells.paid(m)}
              </td>
              {hasUnit && (
                <td className={`${CELL} py-1.5 ${INSET_END}`}>
                  {cells.perUnit(m)}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
      <tfoot className="font-medium">
        {footer(0)}
        {footer(1)}
      </tfoot>
    </table>
  );
}
