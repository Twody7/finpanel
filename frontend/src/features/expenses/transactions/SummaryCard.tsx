import { Trans, useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { netTone } from "@/shared/tone";
import { Badge } from "@/shared/ui/Badge";
import { CARD } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";
import type { Summary } from "../api";

/**
 * The month's figures as one card divided into cells (the same band as Home's), with how far
 * sorting has got and what the figures leave out underneath. While entries are unsorted the
 * figures carry an asterisk that the note at the bottom explains. Every money figure here is a
 * total, so "Hide amounts" blurs all of them; the asterisk and the counts stay readable.
 */
export function SummaryCard({ summary: s }: { summary: Summary }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const hasUnsorted = s.source === "live" && s.unsorted > 0;
  const money = (v: string, signDisplay?: "exceptZero") =>
    formatMoney(v, s.currency, locale, { signDisplay });
  const star = hasUnsorted ? "*" : "";
  // A count ratio, not money.
  const percent = s.booked ? Math.round((s.sorted / s.booked) * 100) : 100;
  const progress = s.source === "live" && s.booked > 0;
  const imported = s.source === "imported";
  const notes = hasUnsorted || s.other_currency > 0;
  return (
    <div className={`${CARD} overflow-hidden`}>
      {/* gap-px over a border-coloured ground draws the dividers at every breakpoint. Every
          figure is one unbreakable run (sign, currency, digits and "*"). On a phone Spent
          takes the full width at its full size; Income and Net, a step smaller, start as
          halves of one row. A flex item never shrinks below its unbreakable figure, so when
          one can't fit beside the other it wraps onto a row of its own and grows to fill it:
          the layout gives way, never the number. From sm the three share one row. */}
      <dl className="flex flex-wrap gap-px bg-border">
        <div className="grow basis-full bg-surface p-4 sm:basis-0 sm:p-5">
          <Stat
            nowrap
            label={t("expenses.summary.spent")}
            value={
              <>
                <Sensitive>{money(s.spent)}</Sensitive>
                {star}
              </>
            }
            // The asterisk alone undersells it: say how much spending is still unsorted.
            note={
              hasUnsorted && sign(s.unsorted_out_total) > 0 ? (
                <Trans
                  i18nKey="expenses.summary.notYetSorted"
                  values={{ amount: money(s.unsorted_out_total) }}
                  components={{ amount: <Sensitive /> }}
                />
              ) : undefined
            }
          />
        </div>
        <div className="grow basis-[calc(50%-0.5px)] bg-surface p-4 sm:basis-0 sm:p-5">
          <Stat
            fit
            label={t("expenses.summary.income")}
            value={
              <>
                <Sensitive>{money(s.income)}</Sensitive>
                {star}
              </>
            }
          />
        </div>
        <div className="grow basis-[calc(50%-0.5px)] bg-surface p-4 sm:basis-0 sm:p-5">
          <Stat
            fit
            label={t("expenses.summary.net")}
            // Green above zero, red below; the sign says it too.
            value={
              <span className={netTone(s.net)}>
                <Sensitive>{money(s.net, "exceptZero")}</Sensitive>
                {star}
              </span>
            }
          />
        </div>
      </dl>
      {(progress || imported || notes) && (
        <div className="flex flex-col gap-2 border-t border-border px-4 py-3 sm:px-5">
          {(progress || imported) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-text-muted">
              {imported && <Badge>{t("expenses.summary.imported")}</Badge>}
              {progress && (
                <>
                  <div
                    role="progressbar"
                    aria-label={t("expenses.summary.progress", {
                      sorted: s.sorted,
                      total: s.booked,
                    })}
                    aria-valuemin={0}
                    aria-valuemax={s.booked}
                    aria-valuenow={s.sorted}
                    className="h-2 w-full overflow-hidden rounded-full bg-surface-subtle sm:w-48"
                  >
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <span className="font-medium tabular-nums text-text">
                    {t("expenses.summary.progress", {
                      sorted: s.sorted,
                      total: s.booked,
                    })}
                  </span>
                  {s.unsorted > 0 && (
                    <span className="tabular-nums">
                      {t("expenses.summary.toSort", { count: s.unsorted })}
                    </span>
                  )}
                  {s.pending_count > 0 && (
                    <span className="tabular-nums">
                      <Trans
                        i18nKey="expenses.summary.pending"
                        values={{ amount: money(s.pending_total) }}
                        components={{ amount: <Sensitive /> }}
                      />
                    </span>
                  )}
                </>
              )}
            </div>
          )}
          {notes && (
            <p className="max-w-prose text-xs text-text-muted">
              {hasUnsorted &&
                `${t("expenses.summary.unsortedNote", { count: s.unsorted })} `}
              {s.other_currency > 0 &&
                t("expenses.summary.otherCurrency", {
                  count: s.other_currency,
                })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
