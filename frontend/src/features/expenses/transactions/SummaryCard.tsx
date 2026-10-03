import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import type { Summary } from "../api";

export function SummaryCard({ summary: s }: { summary: Summary }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const provisional = s.source === "live" && s.unsorted > 0;
  const money = (v: string, signDisplay?: "exceptZero") =>
    formatMoney(v, s.currency, locale, { signDisplay });
  const star = provisional ? "*" : "";
  // A count ratio, not money.
  const percent = s.booked ? Math.round((s.sorted / s.booked) * 100) : 100;
  return (
    <div className="rounded-lg bg-surface-muted p-4 xl:col-span-2">
      <dl className="flex flex-wrap items-baseline gap-x-8 gap-y-2">
        <Figure
          label={t("expenses.summary.spent")}
          value={`${money(s.spent)}${star}`}
          // The asterisk alone undersells it: say how much spending is still unsorted.
          note={
            provisional && sign(s.unsorted_out_total) > 0
              ? t("expenses.summary.notYetSorted", {
                  amount: money(s.unsorted_out_total),
                })
              : undefined
          }
        />
        <Figure
          label={t("expenses.summary.income")}
          value={`${money(s.income)}${star}`}
        />
        <Figure
          label={t("expenses.summary.net")}
          value={`${money(s.net, "exceptZero")}${star}`}
        />
        {s.source === "imported" && (
          <Badge>{t("expenses.summary.imported")}</Badge>
        )}
      </dl>
      {s.source === "live" && s.booked > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-text-muted">
          <div
            role="progressbar"
            aria-label={t("expenses.summary.progress", {
              sorted: s.sorted,
              total: s.booked,
            })}
            aria-valuemin={0}
            aria-valuemax={s.booked}
            aria-valuenow={s.sorted}
            className="h-2 w-48 overflow-hidden rounded-full bg-surface"
          >
            <div
              className="h-full bg-primary"
              style={{ width: `${percent}%` }}
            />
          </div>
          <span>
            {t("expenses.summary.progress", {
              sorted: s.sorted,
              total: s.booked,
            })}
          </span>
          {s.unsorted > 0 && (
            <span>{t("expenses.summary.toSort", { count: s.unsorted })}</span>
          )}
          {s.pending_count > 0 && (
            <span>
              {t("expenses.summary.pending", {
                amount: money(s.pending_total),
              })}
            </span>
          )}
        </div>
      )}
      {(provisional || s.other_currency > 0) && (
        <p className="mt-2 max-w-prose text-xs text-text-muted">
          {provisional &&
            `* ${t("expenses.summary.provisional", { count: s.unsorted })} `}
          {s.other_currency > 0 &&
            t("expenses.summary.otherCurrency", { count: s.other_currency })}
        </p>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: string;
}) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-text-muted">
        {label}
      </dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
      {note && <dd className="text-xs tabular-nums text-text-muted">{note}</dd>}
    </div>
  );
}
