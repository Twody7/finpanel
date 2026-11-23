import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { Category } from "./useCategories";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import { useRules, type Rule } from "@/features/expenses/api";
import { ruleName } from "@/features/expenses/rules/ruleName";
import { useLastTwelve } from "@/features/expenses/overview/useLastTwelve";
import { currentMonth, monthName } from "@/features/expenses/month";
import { api, unwrap } from "@/shared/api/client";
import {
  compare,
  fromUnits,
  negate,
  ratio,
  sign,
  sum,
  toUnits,
} from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { Badge } from "@/shared/ui/Badge";
import { SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Tooltip } from "@/shared/ui/Tooltip";

// Fetched for the wide, two-column panel; the single column shows the first five.
const LATEST = 10;
const NARROW_LATEST = 5;
const RULES_SHOWN = 5;

/** The category's newest entries and how many it holds in all, across every month. */
function useLatest(categoryId: string) {
  return useQuery({
    // Under "expenses", so whatever refreshes the transaction lists refreshes this too.
    queryKey: ["expenses", "category-latest", categoryId],
    queryFn: async () =>
      unwrap(
        await api.GET("/transactions", {
          params: {
            query: { view: "all", category_id: categoryId, limit: LATEST },
          },
        }),
      ),
  });
}

const HATCH =
  "repeating-linear-gradient(45deg, rgb(var(--surface) / 0.5) 0 2px, transparent 2px 5px)";

/**
 * What a category holds: how many entries and when the last came, twelve months of totals,
 * the rules that set it and its latest entries. Read-only: editing stays in the list's row.
 * `heading` off where a dialog already names the category in its title.
 */
export function CategoryDetails({
  category: c,
  categories,
  heading = true,
}: {
  category: Category;
  categories: Category[];
  heading?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const words = displayLocale(i18n.language, locale);
  const headingId = useId();
  const latest = useLatest(c.id);
  const rulesQuery = useRules();
  const twelve = useLastTwelve(categories);
  const [hidden] = useHideAmounts();
  const income = c.kind === "income";
  const currency = twelve.currency;

  const money = (a: string) =>
    currency ? formatMoney(a, currency, locale) : a;
  const day = (iso: string, year = false) =>
    new Intl.DateTimeFormat(words, {
      day: "numeric",
      month: "short",
      ...(year ? { year: "numeric" as const } : {}),
      timeZone: "UTC",
    }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

  // Each month's total for this category, as money spent (or received, for income).
  const bars = twelve.months.map((m) => {
    const total =
      m.categories.find((x) => x.category_id === c.id)?.total ?? "0";
    return {
      month: m.month,
      source: m.source,
      amount: income ? total : negate(total),
    };
  });
  const recorded = bars.filter((b) => b.source !== "empty");
  const yearTotal = sum(recorded.map((b) => b.amount));
  const average =
    recorded.length > 0
      ? fromUnits(toUnits(yearTotal) / BigInt(recorded.length))
      : "0";
  // The scale: the largest month, printed at the top in place of an axis.
  const tallest = bars.reduce(
    (top, b) => (compare(b.amount, top) > 0 ? b.amount : top),
    "0",
  );
  const anyTotals = bars.some((b) => sign(b.amount) !== 0);
  const importedWith = bars.filter(
    (b) => b.source === "imported" && sign(b.amount) !== 0,
  ).length;
  const now = currentMonth();

  const rules = (rulesQuery.data ?? [])
    .filter((r) => r.category_ids.includes(c.id))
    .sort(
      (a, b) =>
        Number(running(b)) - Number(running(a)) ||
        b.matched_this_year - a.matched_this_year,
    );
  const name = (id: string) => {
    const other = categories.find((x) => x.id === id);
    return other ? `${other.emoji} ${other.name}` : "";
  };

  const count = latest.data?.total ?? 0;
  const loading = latest.isPending || twelve.isPending;

  return (
    // Its own width, not the window's, decides the layout: wide beside the list on a big
    // screen it splits in two; in a dialog or a narrower column it stays one.
    <div className="flex flex-col gap-5 [container-type:inline-size]">
      {heading && (
        <SectionHeader
          titleId={headingId}
          title={
            <>
              <span aria-hidden="true" className="emoji mr-1.5">
                {c.emoji}
              </span>
              {c.name}
            </>
          }
          description={[
            t(income ? "categories.income" : "categories.expense"),
            c.is_utility ? t("categories.utility") : null,
            c.is_utility && c.unit ? c.unit : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
      )}

      {loading ? (
        <div className="flex flex-col gap-3" aria-hidden="true">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : (
        <div className="grid gap-5 [@container(min-width:44rem)]:grid-cols-2 [@container(min-width:44rem)]:gap-x-6">
          <div className="flex min-w-0 flex-col gap-5">
            <div className="flex flex-col gap-1 text-sm text-text-muted">
              <p>
                {count > 0 && latest.data?.items[0]
                  ? t("categories.details.count", {
                      count,
                      date: day(latest.data.items[0].effective_date, true),
                    })
                  : importedWith > 0
                    ? t("categories.details.importedOnly", {
                        count: importedWith,
                      })
                    : t("categories.details.nothing")}
              </p>
              {anyTotals && (
                <p>
                  {t(
                    income
                      ? "categories.details.receivedYear"
                      : "categories.details.spentYear",
                  )}{" "}
                  <Sensitive>
                    <span className="font-medium text-text tabular-nums">
                      {money(yearTotal)}
                    </span>
                  </Sensitive>{" "}
                  ·{" "}
                  <Sensitive>
                    <span className="tabular-nums">{money(average)}</span>
                  </Sensitive>{" "}
                  {t("categories.details.perMonth")}
                </p>
              )}
            </div>

            <section className="flex flex-col gap-2 border-t border-border pt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-text">
                  {t("categories.details.twelve")}
                </h3>
                {anyTotals && (
                  <span className="flex flex-wrap items-center gap-x-3 text-xs text-text-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block w-4 border-t-2 border-dashed border-text-muted"
                      />
                      {t("categories.details.average")}
                    </span>
                    {importedWith > 0 && (
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block h-2.5 w-4 rounded-sm bg-chart-other"
                          style={{ backgroundImage: HATCH }}
                        />
                        {t("categories.details.imported")}
                      </span>
                    )}
                  </span>
                )}
              </div>
              {!anyTotals ? (
                <p className="py-6 text-center text-sm text-text-muted">
                  {t("categories.details.noTotals")}
                </p>
              ) : (
                <>
                  <div className="relative" aria-hidden="true">
                    {/* No axis: the largest month's figure is the scale. */}
                    <span className="absolute -top-0.5 right-0 text-xs text-text-muted tabular-nums">
                      <Sensitive>{money(tallest)}</Sensitive>
                    </span>
                    <div className="relative mt-4 flex h-28 items-end [@container(min-width:44rem)]:h-44 gap-1 border-b border-border">
                      <div
                        className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-dashed border-text-muted"
                        style={{
                          bottom: `${Math.max(0, ratio(average, tallest)) * 100}%`,
                        }}
                      />
                      {bars.map((b) => (
                        <Tooltip
                          key={b.month}
                          side="top"
                          hoverOnly
                          follow
                          label={
                            hidden
                              ? t("categories.details.tipHidden", {
                                  month: monthName(b.month, words),
                                })
                              : t(
                                  b.month === now
                                    ? "categories.details.tipSoFar"
                                    : "categories.details.tip",
                                  {
                                    month: monthName(b.month, words),
                                    amount: money(b.amount),
                                  },
                                )
                          }
                        >
                          <div className="flex h-full flex-1 items-end justify-center">
                            {sign(b.amount) > 0 && (
                              <div
                                className="w-full max-w-4 rounded-t-sm [@container(min-width:44rem)]:max-w-6"
                                style={{
                                  height: `${ratio(b.amount, tallest) * 100}%`,
                                  backgroundColor: twelve.series.colour(c.id)
                                    .css,
                                  ...(b.source === "imported"
                                    ? { backgroundImage: HATCH }
                                    : {}),
                                }}
                              />
                            )}
                          </div>
                        </Tooltip>
                      ))}
                    </div>
                    <div className="mt-1 flex gap-1">
                      {bars.map((b) => (
                        <span
                          key={b.month}
                          className={`flex-1 text-center text-[11px] ${b.month === now ? "font-medium text-text" : "text-text-muted"}`}
                        >
                          {initial(b.month, words)}
                        </span>
                      ))}
                    </div>
                  </div>
                  {/* A table ignores sr-only's 1px width: wrapped, it can't widen a phone's page. */}
                  <div className="sr-only">
                    <table>
                      <caption>{t("categories.details.twelve")}</caption>
                      <tbody>
                        {bars.map((b) => (
                          <tr key={b.month}>
                            <th scope="row">{monthName(b.month, words)}</th>
                            <td>{hidden ? "—" : money(b.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          </div>
          {/* Side by side, a rule between the columns stands in for the one above. */}
          <div className="flex min-w-0 flex-col gap-5 [@container(min-width:44rem)]:border-l [@container(min-width:44rem)]:border-border [@container(min-width:44rem)]:pl-6">
            <section className="flex flex-col gap-2 border-t border-border pt-4 [@container(min-width:44rem)]:border-t-0 [@container(min-width:44rem)]:pt-0">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-text">
                  {t("categories.details.rules")}
                </h3>
                <AppLink to="/expenses/rules" className="link text-sm">
                  {t("categories.details.manageRules")}
                </AppLink>
              </div>
              {rules.length === 0 ? (
                <p className="text-sm text-text-muted">
                  {t("categories.details.noRules")}
                </p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {rules.slice(0, RULES_SHOWN).map((r) => (
                    <li key={r.id} className="flex flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2">
                        {/* The rule's entries this month, as the Rules tab links them. */}
                        <AppLink
                          to="/expenses/transactions"
                          search={{ month: now, view: "all", rule: r.id }}
                          // A name reads as words; match text keeps its monospace, as in Rules.
                          className={
                            r.label?.trim()
                              ? "link"
                              : "link font-mono text-[13px]"
                          }
                        >
                          “{ruleName(r)}”
                        </AppLink>
                        {!r.enabled ? (
                          <Badge tone="neutral">
                            {t("categories.details.off")}
                          </Badge>
                        ) : r.paused ? (
                          <Badge tone="warning">
                            {t("categories.details.paused")}
                          </Badge>
                        ) : null}
                      </span>
                      <span className="text-xs text-text-muted">
                        {r.matched_this_year > 0 && r.last_match
                          ? t("categories.details.matched", {
                              count: r.matched_this_year,
                              date: day(r.last_match),
                            })
                          : t("categories.details.noMatches")}
                        {r.category_ids.length > 1 &&
                          ` · ${t("categories.details.alsoOffers", {
                            names: r.category_ids
                              .filter((id) => id !== c.id)
                              .map(name)
                              .filter(Boolean)
                              .join(", "),
                          })}`}
                      </span>
                    </li>
                  ))}
                  {rules.length > RULES_SHOWN && (
                    <li>
                      <AppLink to="/expenses/rules" className="link text-sm">
                        {t("categories.details.moreRules", {
                          count: rules.length - RULES_SHOWN,
                        })}
                      </AppLink>
                    </li>
                  )}
                </ul>
              )}
            </section>

            {(count > 0 || importedWith > 0) && (
              <section className="flex flex-col gap-2 border-t border-border pt-4">
                <h3 className="text-sm font-semibold text-text">
                  {t("categories.details.latest")}
                </h3>
                {count === 0 ? (
                  <p className="text-sm text-text-muted">
                    {t("categories.details.noTransactions")}
                  </p>
                ) : (
                  <ul className="flex flex-col divide-y divide-border text-sm">
                    {latest.data!.items.map((x, i) => (
                      <li
                        key={x.id}
                        className={`grid-cols-[3.5rem_minmax(0,1fr)_auto] items-start gap-3 py-2 ${i < NARROW_LATEST ? "grid" : "hidden [@container(min-width:44rem)]:grid"}`}
                      >
                        <span className="text-text-muted tabular-nums">
                          {day(x.effective_date)}
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-text">
                            {x.description || x.counterparty_name}
                          </span>
                          <span className="truncate text-xs text-text-muted">
                            {x.account_name}
                          </span>
                        </span>
                        <span className="flex flex-col items-end gap-1">
                          <span
                            className={`whitespace-nowrap tabular-nums ${sign(x.amount) > 0 ? "text-success" : "text-text"}`}
                          >
                            {formatMoney(x.amount, x.currency, locale, {
                              signDisplay: "exceptZero",
                            })}
                          </span>
                          {x.status === "pending" && (
                            <Badge tone="neutral">
                              {t("expenses.outcome.sortOnceBooked")}
                            </Badge>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** A rule still categorising new entries: on, and not waiting on an archived category. */
const running = (r: Rule) => r.enabled && !r.paused;

/** A month's initial ("J"), for a label under a bar too narrow for its name. */
const initial = (m: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { month: "narrow", timeZone: "UTC" }).format(
    new Date(`${m}-01T00:00:00Z`),
  );
