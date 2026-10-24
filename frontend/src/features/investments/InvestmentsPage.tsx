import { useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
import { useNow } from "@/shared/useNow";
import { Alert } from "@/shared/ui/Alert";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useOverview, type Overview } from "./api";
import { BrokerCashCard } from "./BrokerCash";
import {
  HoldingDialog,
  type HoldingActions,
  type HoldingRequest,
} from "./HoldingDialog";
import { HoldingsCard, HoldingsCardSkeleton } from "./HoldingsCard";
import { InvestmentsKpis, InvestmentsKpisSkeleton } from "./InvestmentsKpis";
import { SplitBar, splitShown } from "./SplitBar";
import { StartPanel } from "./StartPanel";
import { when } from "./units";

/**
 * Below 1800px the sections stack in reading order: figures, split, holdings, cash. From 3xl,
 * two columns on one template, so their edges line up: the figures beside the split (peers,
 * equal height), then the holdings beside the cash, which keeps its own height and stays in
 * view (a short panel beside a long list is not its peer).
 */
const GRID = "grid grid-cols-1 gap-6 3xl:grid-cols-[minmax(0,1fr)_32rem]";
const SIDE = "3xl:sticky 3xl:top-6 3xl:self-start";

/**
 * The household's investments: what its holdings are worth today and how that moved, how it
 * splits by kind, every holding grouped by kind with the accounts it is held in, and the cash
 * at brokers and exchanges, which stays outside the total. Children's holdings never appear
 * here.
 */
export function InvestmentsPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("investments.title"));
  const overview = useOverview();
  const [request, setRequest] = useState<HoldingRequest | null>(null);
  const actions: HoldingActions = useMemo(
    () => ({
      recordBuy: () => setRequest({ mode: "buy" }),
      buyMore: (line) => setRequest({ mode: "more", line }),
      menu: (line, action) => setRequest({ mode: action, line }),
      relist: (line) => setRequest({ mode: "relist", line }),
    }),
    [],
  );
  const data = overview.data;

  return (
    <section className={PAGE}>
      <PageHeader
        title={t("investments.title")}
        description={
          data ? (
            <PricesLine overview={data} />
          ) : overview.isPending ? (
            <Skeleton className="mt-1 h-4 w-48" />
          ) : undefined
        }
      />
      {/* A failed refresh keeps the figures already shown: only a first load that fails
          takes their place. */}
      {!data && overview.isError ? (
        <Alert tone="danger" role="alert">
          {errorMessage(overview.error, t)}
        </Alert>
      ) : !data ? (
        <div aria-busy="true" className={GRID}>
          <InvestmentsKpisSkeleton />
          <Skeleton className="h-28 rounded-lg" />
          <HoldingsCardSkeleton />
        </div>
      ) : data.groups.length === 0 ? (
        <>
          <StartPanel onRecordBuy={actions.recordBuy} />
          {data.broker_cash.length > 0 && <BrokerCashCard overview={data} />}
        </>
      ) : (
        <Sections overview={data} actions={actions} />
      )}
      {request && (
        <HoldingDialog request={request} onClose={() => setRequest(null)} />
      )}
    </section>
  );
}

function Sections({
  overview,
  actions,
}: {
  overview: Overview;
  actions: HoldingActions;
}) {
  const split = splitShown(overview).length >= 2;
  const cash = overview.broker_cash.length > 0;

  return (
    <div className={GRID}>
      {/* With one kind there is no split: the figures take the whole row. */}
      <InvestmentsKpis
        overview={overview}
        className={split ? "" : "3xl:col-span-2"}
      />
      {split && <SplitBar overview={overview} />}
      {/* Holdings keep the first column even with no cash beside them: across both, a
          six-column table is mostly air between a name and its figures. */}
      <HoldingsCard overview={overview} actions={actions} />
      {cash && <BrokerCashCard overview={overview} className={SIDE} />}
    </div>
  );
}

/**
 * How fresh the prices are, under the title: "Prices from today, 16:10", and how many are out
 * of date. Plain text, never announced: automatic refreshes would chatter.
 */
function PricesLine({ overview }: { overview: Overview }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const now = useNow(60_000);
  if (overview.groups.length === 0) return null;
  if (!overview.prices_as_of) return <>{t("investments.prices.waiting")}</>;
  const at = when(
    overview.prices_as_of,
    now,
    displayLocale(i18n.language, locale),
    locale,
  );
  return (
    <span className="flex flex-wrap items-center gap-x-1.5">
      <span>
        <Trans
          i18nKey={`investments.prices.${at.kind}`}
          values={at}
          components={{ time: <time dateTime={overview.prices_as_of} /> }}
        />
      </span>
      {overview.stale > 0 && (
        <>
          <span aria-hidden="true">·</span>
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-warning"
          />
          <span>
            {t("investments.prices.outOfDate", { count: overview.stale })}
          </span>
        </>
      )}
    </span>
  );
}
