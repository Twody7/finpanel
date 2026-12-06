import { useTranslation } from "react-i18next";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { ShowMeAround } from "@/app/tours/ShowMeAround";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { CardRow } from "@/shared/ui/Card";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { useItems, useNetWorth, useNetWorthHistory } from "./api";
import { HistoryCard, HistoryCardSkeleton } from "./HistoryChart";
import { ItemsCard } from "./ItemsCard";
import { NetWorthFigures, NetWorthFiguresSkeleton } from "./NetWorthFigures";
import { SplitCard, SplitCardSkeleton } from "./SplitCard";
import "./tour";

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

  return (
    <section className={PAGE}>
      <PageHeader title={t("networth.title")} actions={<ShowMeAround />} />
      {/* A failed refresh keeps the figures already shown: only a first load that fails
          takes their place. */}
      {!data && summary.isError ? (
        <Alert tone="danger" role="alert">
          {errorMessage(summary.error, t)}
        </Alert>
      ) : (
        // One tree whatever the figures say, so the things owned and owed keep their place
        // (and an open dialog) as the figures load, or as the first thing counted brings in
        // the chart and the split.
        <div aria-busy={!data || undefined} className="flex flex-col gap-6">
          {!data ? (
            <CardRow cols="2:3">
              <NetWorthFiguresSkeleton stacked className="h-full" />
              <HistoryCardSkeleton className="h-full" />
            </CardRow>
          ) : data.has_data ? (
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
          ) : (
            <NetWorthFigures netWorth={data} liquidItems={false} />
          )}
          <CardRow cols="2:3">
            {!data ? (
              <SplitCardSkeleton className="h-full" />
            ) : (
              data.has_data && (
                <SplitCard netWorth={data} items={items} className="h-full" />
              )
            )}
            {/* Alone (nothing counted yet), it takes the whole row. */}
            <ItemsCard
              leftOut={data?.left_out ?? []}
              className={data && !data.has_data ? "xl:col-span-full" : "h-full"}
            />
          </CardRow>
        </div>
      )}
    </section>
  );
}
