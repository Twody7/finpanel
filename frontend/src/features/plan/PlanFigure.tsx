import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { monthName } from "@/features/expenses/month";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Stat } from "@/shared/ui/Stat";
import { usePlanCurrent } from "./api";

// The grid span comes from the band (`className`), which knows which cells are beside it.
const CELL = "bg-surface p-4 sm:p-5";

/**
 * Where this month's plan stands, as a cell of Home's KPI band: the month's plan as a
 * link, a figure, and a note by status. The band decides whether the cell shows (the plan
 * page is on and the plan set up, or still loading) and its span; while loading, the cell is
 * held with placeholders so the band does not reflow. An unconfigured plan renders nothing.
 */
export function PlanFigure({ className = "" }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const currency = useHousehold().data?.base_currency ?? "EUR";
  const { data, isPending } = usePlanCurrent();

  if (isPending) {
    return (
      <div className={`${CELL} ${className}`} aria-hidden="true">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-28" />
          <Skeleton className="h-3 w-32" />
        </div>
      </div>
    );
  }
  if (!data?.configured) return null;

  const vocab = displayLocale(i18n.language, locale);
  const money = (v: string) => formatMoney(v, currency, locale);
  const short = sign(data.short) > 0;

  let value: ReactNode;
  let note: ReactNode;
  switch (data.status) {
    case "waiting":
      value = <Sensitive>{money(data.available)}</Sensitive>;
      note = t("home.plan.waiting");
      break;
    case "ready":
      value = short ? "—" : <Sensitive>{money(data.available)}</Sensitive>;
      note = short ? (
        <Trans
          i18nKey="home.plan.short"
          values={{ amount: money(data.short) }}
          components={{ amount: <Sensitive>{null}</Sensitive> }}
        />
      ) : (
        t("home.plan.ready")
      );
      break;
    case "planned":
      value = t("home.plan.progress", {
        done: data.transfers_done,
        total: data.transfers_total,
      });
      note = t("home.plan.transfersDone");
      break;
    default:
      value = t("home.plan.progress", {
        done: data.transfers_total,
        total: data.transfers_total,
      });
      note = t("home.plan.allDone");
  }

  return (
    <div className={`${CELL} ${className}`}>
      <Stat
        label={
          <AppLink to="/plan" className="link">
            {t("home.plan.label", { month: monthName(data.month, vocab) })}
          </AppLink>
        }
        value={value}
        note={
          <span className="flex flex-col gap-1">
            <span>{note}</span>
            {data.previous_open && (
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-warning"
                />
                <AppLink
                  to="/plan"
                  search={{ month: data.previous_open }}
                  className="link"
                >
                  {t("home.plan.previousOpen", {
                    month: monthName(data.previous_open, vocab),
                  })}
                </AppLink>
              </span>
            )}
          </span>
        }
      />
    </div>
  );
}
