import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { CardRow } from "@/shared/ui/Card";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { useItems, useNetWorth, useNetWorthHistory } from "./api";
import { HistoryCard, HistoryCardSkeleton } from "./HistoryChart";
import { NetWorthFigures, NetWorthFiguresSkeleton } from "./NetWorthFigures";
import { SplitCard, SplitCardSkeleton } from "./SplitCard";

/**
 * What the household is worth: Total and Liquid with their changes, their history at each
 * month end, how what is owned splits, and the things owned and debts no bank tracks. Below xl
 * one column in that order; from xl two rows of a narrow and a wide column, the figures beside
 * the history, then the split beside the things owned and owed, so the columns line up.
 * With nothing counted yet, the figures alone, then the things owned and owed: no empty
 * chart and no empty split.
 */
export function NetWorthPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("networth.title"));
  const summary = useNetWorth();
  // Asked for alongside the figures rather than once they arrive.
  useNetWorthHistory();
  const items = useItems().data ?? [];
  const data = summary.data;
  // "Things you own and owe" goes here: beside the split from xl, after it below.
  const itemsCard: ReactNode = null;

  return (
    <section className={PAGE}>
      <PageHeader title={t("networth.title")} />
      {/* A failed refresh keeps the figures already shown: only a first load that fails
          takes their place. */}
      {!data && summary.isError ? (
        <Alert tone="danger" role="alert">
          {errorMessage(summary.error, t)}
        </Alert>
      ) : !data ? (
        <div aria-busy="true" className="flex flex-col gap-6">
          <CardRow cols="2:3">
            <NetWorthFiguresSkeleton stacked className="h-full" />
            <HistoryCardSkeleton className="h-full" />
          </CardRow>
          <CardRow cols="2:3">
            <SplitCardSkeleton className="h-full" />
          </CardRow>
        </div>
      ) : data.has_data ? (
        <>
          <CardRow cols="2:3">
            <NetWorthFigures
              netWorth={data}
              liquidItems={items.some((i) => i.liquid)}
              stacked
              className="h-full"
            />
            <HistoryCard
              currency={data.currency}
              asOf={data.as_of}
              className="h-full"
            />
          </CardRow>
          <CardRow cols="2:3">
            <SplitCard netWorth={data} items={items} className="h-full" />
            {itemsCard}
          </CardRow>
        </>
      ) : (
        <>
          <NetWorthFigures netWorth={data} liquidItems={false} />
          {itemsCard}
        </>
      )}
    </section>
  );
}
