/**
 * The wide tier's one grid (UX §3.1, §5.3): the months-across table and the chart above it
 * are both a `table-fixed w-full` table with this colgroup and this minimum width, laid out
 * by the browser from the same rem widths. Two cards of one width then give the same
 * columns, so each month's bar sits over its month column at any width and any root font
 * size, with nothing measured and no width written twice.
 */

/** The fixed columns, the card's inset included: label 5rem past it, Total 6rem, Average 6rem past it. */
export const ACROSS_COLUMNS = {
  label: "w-24 sm:w-[6.25rem]",
  total: "w-24",
  average: "w-28 sm:w-[7.25rem]",
} as const;
/** The same columns in rem, from sm up (the wide tier is always past sm). */
const FIXED_REM = 6.25 + 6 + 7.25;
/** A month's narrowest column: a 4-digit bill ("€1,094.25", 71px) plus `px-1.5` and 1px. */
const MONTH_MIN_REM = 5.25;
/** The grid never gets narrower: below it, its wrapper scrolls instead of cells spilling. */
export const ACROSS_MIN_REM = FIXED_REM + 12 * MONTH_MIN_REM;
/** PAGE's side padding at md (px-6 twice; 2xl's wider padding only starts above this tier). */
const PAGE_PADDING_REM = 3;
const CARD_BORDERS_REM = 2 / 16;
/**
 * The page column (`<main>`, PAGE's padding included) from which months go across: every
 * month gets its narrowest column. Below it the split tier applies.
 */
export const WIDE_TIER_REM = Math.ceil(
  ACROSS_MIN_REM + CARD_BORDERS_REM + PAGE_PADDING_REM,
);
/** Where nothing measures `<main>`: the viewport that gives that column beside the 64px rail. */
export const WIDE_TIER_QUERY = `(min-width: ${WIDE_TIER_REM * 16 + 64}px)`;

/** The grid's table: put it straight in a CARD (no side padding) inside `ACROSS_WRAPPER`. */
export const ACROSS_TABLE = "w-full table-fixed";
export const ACROSS_TABLE_STYLE = { minWidth: `${ACROSS_MIN_REM}rem` } as const;
/** A safety net only: from WIDE_TIER_REM nothing scrolls. */
export const ACROSS_WRAPPER = "overflow-x-auto";
/** The rule between Dec and Total; the chart draws it transparent, so the columns match. */
export const ACROSS_TOTALS_RULE = "border-l";

/** Label, twelve equal months, Total, Average. */
export function AcrossColgroup() {
  return (
    <colgroup>
      <col className={ACROSS_COLUMNS.label} />
      {Array.from({ length: 12 }, (_, i) => (
        <col key={i} />
      ))}
      <col className={ACROSS_COLUMNS.total} />
      <col className={ACROSS_COLUMNS.average} />
    </colgroup>
  );
}
