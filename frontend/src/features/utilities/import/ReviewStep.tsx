import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { monthName } from "@/features/expenses/overview/labels";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Sensitive } from "@/shared/ui/Sensitive";
import { TD, TH, TR } from "@/shared/ui/Table";
import type { UtilityOut } from "../api";
import { formatQuantity } from "../quantity";
import type { ImportChange, ImportOut } from "./importState";

type Props = {
  /** The dry run's answer: only values that are new or differ from the stored ones. */
  review: ImportOut;
  utilities: UtilityOut[];
  /** The utilities in the order they were sent. */
  order: string[];
  /** The sheet each utility comes from, by category id (none for a CSV: one source). */
  sources?: Record<string, string>;
  /** Months ("YYYY-MM") Expenses covers: its amounts show there, the sheet's are kept aside. */
  covered: Set<string>;
  currency: string;
};

/**
 * What the import writes (UX §9.4): per utility, the months with something new, each value
 * with the one it replaces. Typed readings it replaces are named above, the one thing to stop
 * and read. Nothing is ever deleted, so nothing here is.
 */
export function ReviewStep({
  review,
  utilities,
  order,
  sources,
  covered,
  currency,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const short = (m: string) => monthName(m, vocab, "short");

  const ids = [
    ...order,
    ...review.changes
      .map((c) => c.category_id)
      .filter((id) => !order.includes(id)),
  ].filter((id, i, all) => all.indexOf(id) === i);
  const groups = ids
    .map((id) => ({
      utility: utilities.find((u) => u.category_id === id),
      changes: review.changes.filter((c) => c.category_id === id),
    }))
    .filter(
      (g): g is { utility: UtilityOut; changes: ImportChange[] } =>
        !!g.utility && g.changes.length > 0,
    );

  if (groups.length === 0)
    return (
      <p className="rounded-md border border-border bg-surface-subtle px-4 py-6 text-center text-sm text-text-muted">
        {t("utilities.import.nothingNew")}
      </p>
    );

  const typed = groups
    .map((g) => ({
      name: g.utility.name,
      months: g.changes.filter((c) => c.replaces_typed).map((c) => c.month),
    }))
    .filter((g) => g.months.length > 0);
  const typedCount = typed.reduce((n, g) => n + g.months.length, 0);

  return (
    <div className="flex flex-col gap-6">
      {typedCount > 0 && (
        <Alert tone="warning" className="max-w-prose">
          {t("utilities.import.typedReplaced", {
            count: typedCount,
            list: typed
              .map((g) => `${g.name} ${g.months.map(short).join(", ")}`)
              .join(" · "),
          })}
        </Alert>
      )}
      {groups.map(({ utility, changes }) => (
        <UtilityReview
          key={utility.category_id}
          utility={utility}
          changes={changes}
          source={sources?.[utility.category_id]}
          covered={covered}
          currency={currency}
          short={short}
        />
      ))}
    </div>
  );
}

function UtilityReview({
  utility,
  changes,
  source,
  covered,
  currency,
  short,
}: {
  utility: UtilityOut;
  changes: ImportChange[];
  source: string | undefined;
  covered: Set<string>;
  currency: string;
  short: (m: string) => string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const months = [...new Set(changes.map((c) => c.month))].sort();
  const find = (month: string, field: ImportChange["field"]) =>
    changes.find((c) => c.month === month && c.field === field);
  const showUsed = changes.some((c) => c.field === "consumption");
  const quantity = (v: string) =>
    utility.unit ? `${formatQuantity(v, locale)} ${utility.unit}` : v;
  const money = (v: string) => (
    <Sensitive>{formatMoney(v, currency, locale)}</Sensitive>
  );
  const coveredPaid = months.filter(
    (m) => covered.has(m) && find(m, "paid") !== undefined,
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-base font-semibold text-text">
        {utility.emoji} {utility.name}
      </h3>
      {/* Where the figures came from, before anything is written. */}
      {source !== undefined && (
        <p className="text-sm text-text-muted">
          {t("utilities.import.fromSheet", { sheet: source })}
        </p>
      )}
      <div className="overflow-x-auto">
        {/* One fixed set of columns for every utility's table, so Used and Paid end at
            the same place in each, whatever a cell holds (a "Typed" line widens none). */}
        <table
          aria-labelledby={headingId}
          className="w-full min-w-[20rem] max-w-2xl table-fixed text-sm"
        >
          <colgroup>
            <col className="w-[28%]" />
            <col className="w-[36%]" />
            <col className="w-[36%]" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className={`${TH} text-left`}>
                {t("utilities.table.month")}
              </th>
              {showUsed ? (
                <th scope="col" className={`${TH} text-right`}>
                  {t("utilities.table.used")}
                </th>
              ) : (
                // Its column is kept, empty, so Paid stays where the other tables have it.
                <td className={TH} />
              )}
              <th scope="col" className={`${TH} text-right`}>
                {t("utilities.table.paid")}
              </th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => {
              const used = find(m, "consumption");
              const paid = find(m, "paid");
              const inExpenses = covered.has(m);
              return (
                <tr key={m} className={TR}>
                  <th
                    scope="row"
                    className={`${TD} whitespace-nowrap text-left font-medium`}
                  >
                    {short(m)} {m.slice(0, 4)}
                  </th>
                  {showUsed ? (
                    <td className={`${TD} text-right tabular-nums`}>
                      {used && (
                        <Value
                          value={quantity(used.new)}
                          change={used}
                          old={
                            used.old === null
                              ? null
                              : formatQuantity(used.old, locale)
                          }
                        />
                      )}
                    </td>
                  ) : (
                    <td className={TD} />
                  )}
                  <td className={`${TD} text-right tabular-nums`}>
                    {paid && (
                      <Value
                        value={money(paid.new)}
                        muted={inExpenses}
                        mark={
                          inExpenses ? (
                            <Badge>{t("utilities.import.inExpenses")}</Badge>
                          ) : null
                        }
                        change={paid}
                        old={paid.old === null ? null : money(paid.old)}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {coveredPaid.length > 0 && (
        <p className="text-xs text-text-muted">
          {t("utilities.import.coveredNote", {
            count: coveredPaid.length,
            months: monthRuns(coveredPaid, short),
          })}
        </p>
      )}
    </section>
  );
}

const SLOT = "\u0000";

/** A new value, with the one it replaces under it ("replaces your 288" for a typed one). */
function Value({
  value,
  change,
  old,
  muted = false,
  mark = null,
}: {
  value: ReactNode;
  change: ImportChange;
  old: ReactNode | null;
  muted?: boolean;
  mark?: ReactNode;
}) {
  const { t } = useTranslation();
  // The old value is a node (money is in Sensitive): the sentence is split where it goes.
  const around = (node: ReactNode) => {
    const [before, after] = t(
      change.replaces_typed
        ? "utilities.import.replacesYours"
        : "utilities.import.replaces",
      { value: SLOT },
    ).split(SLOT);
    return (
      <>
        {before}
        {node}
        {after}
      </>
    );
  };
  return (
    <div className="flex flex-col items-end gap-0.5">
      <span
        className={`inline-flex flex-wrap items-center justify-end gap-1.5 ${muted ? "text-text-muted" : "text-text"}`}
      >
        {mark}
        <span>{value}</span>
      </span>
      {old !== null && (
        <span className="inline-flex flex-wrap items-center justify-end gap-1.5 text-xs text-text-muted">
          {change.replaces_typed && (
            <Badge tone="warning">{t("utilities.import.typed")}</Badge>
          )}
          <span>{around(old)}</span>
        </span>
      )}
    </div>
  );
}

/** Months as runs: "Jan–Sep", "Jan, Mar–Apr". */
function monthRuns(months: string[], short: (m: string) => string) {
  const index = (m: string) =>
    Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  const runs: string[][] = [];
  for (const m of months) {
    const run = runs.at(-1);
    if (run && index(m) === index(run.at(-1)!) + 1) run.push(m);
    else runs.push([m]);
  }
  return runs
    .map((r) =>
      r.length > 1 ? `${short(r[0]!)}–${short(r.at(-1)!)}` : short(r[0]!),
    )
    .join(", ");
}
