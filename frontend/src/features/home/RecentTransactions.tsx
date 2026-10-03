import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import type { Category } from "@/features/categories/useCategories";
import { useTransactions, type Txn } from "@/features/expenses/api";
import { useLocale } from "@/features/household/useLocale";
import { formatDate } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Amount } from "./Amount";

const SHOWN = 8;

/** The month's latest entries: the description leads, what it was filed under sits under it. */
export function RecentTransactions({
  month,
  categories,
}: {
  month: string;
  categories: Category[];
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const query = useTransactions({ month, view: "all" });
  const items = (query.data?.items ?? []).slice(0, SHOWN);
  const byId = new Map(categories.map((c) => [c.id, c]));

  function filedAs(x: Txn) {
    if (x.status === "pending")
      return <Badge>{t("expenses.outcome.pending")}</Badge>;
    if (x.classification === "transfer")
      return <span>{t("expenses.outcome.transfer")}</span>;
    if (x.classification === "excluded")
      return <span>{t("expenses.outcome.excluded")}</span>;
    const c = x.category_id ? byId.get(x.category_id) : undefined;
    if (c)
      return (
        <span>
          <span aria-hidden="true" className="emoji mr-1">
            {c.emoji}
          </span>
          {c.name}
        </span>
      );
    return <Badge tone="warning">{t("home.recent.unsorted")}</Badge>;
  }

  return (
    <section aria-labelledby={headingId} className={CARD}>
      <SectionHeader
        titleId={headingId}
        title={t("home.recent.title")}
        className="px-4 pt-4 sm:px-5"
        actions={
          <AppLink
            to="/expenses"
            search={{ month, view: "all" }}
            className="link text-sm"
          >
            {t("home.recent.viewAll")}
          </AppLink>
        }
      />
      {query.isPending ? (
        <div className="flex flex-col gap-3 p-4 sm:p-5">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-text-muted sm:px-5">
          {t("home.recent.empty")}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-border border-t border-border">
          {items.map((x) => (
            <li
              key={x.id}
              className="flex items-center gap-4 px-4 py-3 text-sm sm:px-5"
            >
              <time
                dateTime={x.effective_date}
                className="w-12 shrink-0 text-xs tabular-nums text-text-muted"
              >
                {formatDate(x.effective_date, locale, {
                  day: "2-digit",
                  month: "2-digit",
                })}
              </time>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-medium text-text">
                  {x.description}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-text-muted">
                  {filedAs(x)}
                  <span aria-hidden="true">·</span>
                  <span className="truncate">{x.account_name}</span>
                </span>
              </div>
              <Amount value={x.amount} currency={x.currency} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
