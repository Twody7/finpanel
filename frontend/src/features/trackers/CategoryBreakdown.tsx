import { useId, useMemo, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import {
  compare,
  percentOf,
  ratio,
  sign,
  sum,
  toUnits,
} from "@/shared/decimal";
import { formatMoney, formatPct } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { TrackerFigures } from "./api";

type Side = "in" | "out";
type Figure = TrackerFigures["by_category"][number];

/** One line of the breakdown, worked out from the server's figure and the tracker's categories. */
export type BreakdownLine = {
  key: string;
  categoryId: string | null;
  side: Side;
  /** Null for "No category": the own accounts' entries with none. */
  name: string | null;
  emoji: string | null;
  archived: boolean;
  /** Signed as its side's total, in the base currency. */
  amount: string;
  /** Every counted entry is in another currency: no base amount to show. */
  otherOnly: boolean;
  /** Whole percent of its side's total, "lt1" under half a percent, null for "—". */
  share: number | "lt1" | null;
  /** Its length against the card's largest positive line (0: a stub), null for no bar. */
  bar: number | null;
};

const ONE = 10_000n; // one percent, in decimal.ts's four-place units
const HALF = ONE / 2n;

const isOtherOnly = (f: Figure) => sign(f.amount) === 0 && f.other_currency > 0;

/**
 * A side's shares, each its own whole percent of the side's total, half up (UX §2.4): "lt1"
 * for any positive line under half a percent, null ("—") for a negative or
 * other-currency-only line and for every line of a side whose total is zero or less. They
 * need not add up to 100: a side with a negative line can't.
 */
function sideShares(lines: Figure[]): BreakdownLine["share"][] {
  const total = sum(lines.map((l) => l.amount));
  if (sign(total) <= 0) return lines.map(() => null);
  return lines.map((l) => {
    const s = sign(l.amount);
    if (isOtherOnly(l) || s < 0) return null;
    if (s === 0) return 0;
    const u = toUnits(percentOf(l.amount, total));
    return u < HALF ? "lt1" : Number((u + HALF) / ONE);
  });
}

/**
 * The breakdown's lines in the server's order (per side: largest first, then zero and
 * negative lines, then those only in other currencies, "No category" last). Shares are of
 * the line's side; bars share one scale, the largest positive line of the whole card.
 */
export function breakdownLines(
  figures: TrackerFigures,
  categories: Category[],
): BreakdownLine[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const all = figures.by_category;
  const largest = all.reduce(
    (m, l) => (compare(l.amount, m) > 0 ? l.amount : m),
    "0",
  );
  const shareOf = new Map<Figure, BreakdownLine["share"]>();
  for (const side of ["in", "out"] as const) {
    const lines = all.filter((l) => l.side === side);
    sideShares(lines).forEach((s, i) => shareOf.set(lines[i]!, s));
  }
  const lines: BreakdownLine[] = [];
  for (const l of all) {
    const c = l.category_id ? byId.get(l.category_id) : undefined;
    // As the list's tag: a category it can't name (not loaded, or gone) shows nothing.
    // Its amount still counts in its side's total, so the other shares stay true.
    if (l.category_id && !c) continue;
    const otherOnly = isOtherOnly(l);
    const s = sign(l.amount);
    lines.push({
      key: `${l.side}:${l.category_id ?? "none"}`,
      categoryId: l.category_id,
      side: l.side,
      name: c ? c.name : null,
      emoji: c?.emoji ?? null,
      archived: !!c?.archived_at,
      amount: l.amount,
      otherOnly,
      share: shareOf.get(l) ?? null,
      bar: otherOnly || s < 0 ? null : s === 0 ? 0 : ratio(l.amount, largest),
    });
  }
  return lines;
}

/** The container query widths (UX §2.4): one row per line from 30rem, two columns from 72rem. */
const LINE =
  "-mx-2 grid min-h-11 grid-cols-[minmax(0,1fr)_auto_2.75rem] items-center gap-x-3 rounded-md px-2 py-1.5 text-sm [--name:minmax(6rem,14rem)] " +
  "[@container(min-width:30rem)]:min-h-9 [@container(min-width:30rem)]:grid-cols-[var(--name)_minmax(3rem,1fr)_var(--amount)_3rem] [@container(min-width:30rem)]:gap-x-4 [@container(min-width:30rem)]:py-0 " +
  "[@media(pointer:coarse)]:!min-h-11";
const TWO_COLUMN_NAME =
  "[@container(min-width:72rem)]:[--name:minmax(6rem,12rem)]";
const TRACK =
  "order-last col-span-3 mt-1.5 h-1.5 rounded-full bg-surface-subtle " +
  "[@container(min-width:30rem)]:order-none [@container(min-width:30rem)]:col-span-1 [@container(min-width:30rem)]:mt-0 [@container(min-width:30rem)]:h-2";
const TWO_COLUMNS =
  "[@container(min-width:72rem)]:grid [@container(min-width:72rem)]:grid-cols-2 [@container(min-width:72rem)]:gap-x-10";
const BAR: Record<Side, string> = { in: "bg-chart-3", out: "bg-chart-1" };

/**
 * Where a tracker followed by its total went, by category (UX §2.4), in the figures card in
 * the chart's place: a line per category with its bar, amount and share of its side, "No
 * category" last; In then Out for a "both" tracker. Each line is a link that filters the
 * entries below to it, and back to everything when it is the one shown.
 */
export function CategoryBreakdown({
  figures,
  categories,
  currency,
  activeCategory,
  trackerId,
  onPick,
}: {
  figures: TrackerFigures;
  /** The tracker's categories, archived ones included. */
  categories: Category[];
  currency: string;
  /** The entries' category filter: a category id, or "none". */
  activeCategory?: string;
  trackerId: string;
  /** Told when a line is pressed, with the filter it leads to and the line's name. */
  onPick?: (category: string | undefined, name: string) => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [hidden] = useHideAmounts();
  const titleId = useId();
  const headingId = useId();
  const lines = useMemo(
    () => breakdownLines(figures, categories),
    [figures, categories],
  );
  const groups = (["in", "out"] as const)
    .map((side) => ({ side, lines: lines.filter((l) => l.side === side) }))
    .filter((g) => g.lines.length > 0);
  const headed = figures.kind === "both" || groups.length > 1;
  const twoGroups = groups.length > 1;
  const twoColumns = twoGroups || lines.length > 1;
  const money = (v: string) => formatMoney(v, currency, locale);
  const otherLabel = t("trackers.byCategory.otherOnly");
  // One amount column for every line, as wide as the widest: bars end level, line to line.
  const amountWidth = Math.max(
    0,
    ...lines.map((l) =>
      l.otherOnly
        ? Math.ceil(otherLabel.length * 0.86)
        : money(l.amount).length,
    ),
  );
  const shareText = (s: BreakdownLine["share"]) =>
    s === null
      ? null
      : s === "lt1"
        ? `<${formatPct("1", locale, { decimals: 0 })}`
        : formatPct(String(s), locale, { decimals: 0 });

  const renderLine = (l: BreakdownLine) => {
    const id = l.categoryId ?? "none";
    const active = activeCategory === id;
    const name =
      l.name === null
        ? t("trackers.entries.noCategory")
        : l.archived
          ? t("expenses.outcome.archived", { name: l.name })
          : l.name;
    const share = shareText(l.share);
    const amount = l.otherOnly
      ? otherLabel
      : hidden
        ? t("common.amountHidden")
        : money(l.amount);
    const label = share
      ? t(
          active
            ? "trackers.byCategory.lineActive"
            : "trackers.byCategory.line",
          {
            name,
            amount,
            share,
            side: t(`trackers.byCategory.side.${l.side}`),
          },
        )
      : t(
          active
            ? "trackers.byCategory.lineNoShareActive"
            : "trackers.byCategory.lineNoShare",
          { name, amount },
        );
    return (
      <li key={l.key}>
        <Link
          to="/trackers/{-$tab}"
          params={{ tab: trackerId }}
          search={active ? {} : { category: id }}
          replace
          // Pressing a line keeps the page where it was scrolled (the router resets it).
          resetScroll={false}
          // The router would mark the active line's link "page" (its URL, less the
          // category, matches); a line never links to the URL shown, so exact is never.
          activeOptions={{ exact: true }}
          aria-label={label}
          aria-current={active ? "true" : undefined}
          onClick={() => onPick?.(active ? undefined : id, name)}
          className={`${LINE} ${twoColumns ? TWO_COLUMN_NAME : ""} ${
            active
              ? "bg-surface-subtle shadow-[inset_3px_0_0_rgb(var(--primary))]"
              : "hover:bg-surface-subtle"
          }`}
        >
          <span
            title={name}
            className={`flex min-w-0 items-center gap-2 ${active ? "font-medium" : ""}`}
          >
            <span aria-hidden="true" className="w-5 shrink-0 text-center">
              {l.name === null ? null : l.emoji}
            </span>
            <span
              className={`truncate ${l.name === null ? "text-text-muted" : "text-text"}`}
            >
              {name}
            </span>
          </span>
          <span aria-hidden="true" className={TRACK}>
            {l.bar !== null && (
              <span
                className={`block h-full rounded-full ${BAR[l.side]}`}
                style={{
                  width: l.bar === 0 ? "2px" : `max(2px, ${l.bar * 100}%)`,
                }}
              />
            )}
          </span>
          <span className="text-right font-medium tabular-nums text-text">
            {l.otherOnly ? (
              <span className="text-xs font-normal text-text-muted">
                {otherLabel}
              </span>
            ) : (
              <Sensitive>{money(l.amount)}</Sensitive>
            )}
          </span>
          <span className="text-right text-xs tabular-nums text-text-muted">
            {share ?? "—"}
          </span>
        </Link>
      </li>
    );
  };

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className="[container-type:inline-size]"
      style={{ "--amount": `${amountWidth}ch` } as CSSProperties}
    >
      <h3 id={titleId} className="text-sm font-medium text-text">
        {t("trackers.byCategory.title")}
      </h3>
      {lines.length === 0 ? (
        <p className="mt-2 text-sm text-text-muted">
          {t("trackers.chart.emptyAll")}
        </p>
      ) : (
        <div className={`mt-2 ${twoGroups ? TWO_COLUMNS : ""}`}>
          {groups.map((g) => {
            const sideId = `${headingId}-${g.side}`;
            const split = !twoGroups && g.lines.length > 1;
            return (
              <div key={g.side} className="min-w-0">
                {headed && (
                  <h4
                    id={sideId}
                    className="mb-1 mt-2 text-xs font-medium text-text-muted"
                  >
                    {t(`trackers.byCategory.${g.side}`)}
                  </h4>
                )}
                <ul
                  aria-labelledby={headed ? sideId : undefined}
                  className={`flex flex-col ${
                    split
                      ? `${TWO_COLUMNS} [@container(min-width:72rem)]:grid-flow-col`
                      : ""
                  }`}
                  // Down then across: the largest lines run down the left column first.
                  style={
                    split
                      ? {
                          gridTemplateRows: `repeat(${Math.ceil(g.lines.length / 2)}, auto)`,
                        }
                      : undefined
                  }
                >
                  {g.lines.map(renderLine)}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
