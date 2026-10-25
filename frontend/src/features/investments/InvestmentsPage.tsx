import { useMemo, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { useNow } from "@/shared/useNow";
import { Alert } from "@/shared/ui/Alert";
import { InfoTip } from "@/shared/ui/InfoTip";
import { PAGE, PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useOverview, type Overview } from "./api";
import {
  HoldingDialog,
  type HoldingActions,
  type HoldingRequest,
} from "./HoldingDialog";
import { HoldingsCard, HoldingsCardSkeleton } from "./HoldingsCard";
import { InvestmentsKpis, InvestmentsKpisSkeleton } from "./InvestmentsKpis";
import { RefreshPricesButton } from "./RefreshPricesButton";
import { halvesOf, SplitDonuts, SplitDonutsSkeleton } from "./SplitDonuts";
import { StartPanel } from "./StartPanel";
import { symbolList, when } from "./units";
import { ROW_CONTAINER, ValueCard, ValueCardSkeleton } from "./ValueCard";

/**
 * Below 1800px the sections stack in reading order: figures, the chart row (Split, then
 * Value), holdings. From 3xl, two columns: the figures, then the holdings, on the left; the
 * chart row in a side column across both rows (a summary beside the list it sums up, not its
 * peer), where its two cards stack. The second row is `1fr`, so the tall side column never
 * stretches the figures.
 */
export const GRID =
  "grid grid-cols-1 gap-6 3xl:grid-cols-[minmax(0,1fr)_36rem] 3xl:grid-rows-[auto_1fr]";
/** The side column, never kept in view: taller than most windows (a child's, with their
 *  accounts under the charts). */
export const SIDE_STATIC =
  "3xl:col-start-2 3xl:row-span-2 3xl:row-start-1 3xl:self-start";
/** The side column, kept in view while the holdings scroll on a window tall enough to show
 *  it whole (60rem): a sticky block taller than the window hides its bottom. */
export const SIDE = `3xl:[@media(min-height:60rem)]:sticky 3xl:[@media(min-height:60rem)]:top-6 ${SIDE_STATIC}`;
/**
 * The chart row by how many donuts the split draws: Split in a fixed column (never `auto`:
 * the Split card is a size container, with no width of its own) and Value beside it, once the
 * row is 54rem wide; stacked below. Written out whole, so Tailwind finds every class.
 */
const ROW = {
  0: "grid grid-cols-1 gap-6",
  1: "grid grid-cols-1 gap-6 [@container(min-width:54rem)]:grid-cols-[24.5rem_minmax(0,1fr)]",
  2: "grid grid-cols-1 gap-6 [@container(min-width:54rem)]:grid-cols-[28rem_minmax(0,1fr)]",
} as const;
/** Tailwind's `3xl`, where the split moves to its side column. */
const WIDE = "(min-width: 1800px)";

/**
 * The household's investments: what its holdings are worth today and how that moved, how it
 * splits by kind and by holding, and every holding grouped by kind with the accounts it is
 * held in. The cash at brokers and exchanges is edited on Admin → Accounts. Children's
 * holdings never appear here.
 */
export function InvestmentsPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("investments.title"));
  const overview = useOverview();
  const [request, setRequest] = useState<HoldingRequest | null>(null);
  const actions: HoldingActions = useMemo(
    () => ({
      trade: () => setRequest({ mode: "trade" }),
      buy: (line) => setRequest({ mode: "more", line }),
      sell: (line) => setRequest({ mode: "sold", line }),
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
            <UpdatedLine overview={data} />
          ) : overview.isPending ? (
            <Skeleton className="mt-1 h-4 w-32" />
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
          <ChartRowSkeleton className={SIDE} />
          <HoldingsCardSkeleton />
        </div>
      ) : data.groups.length === 0 ? (
        <StartPanel onTrade={actions.trade} />
      ) : (
        <Sections overview={data} actions={actions} />
      )}
      {request && (
        <HoldingDialog request={request} onClose={() => setRequest(null)} />
      )}
    </section>
  );
}

/**
 * The figures, the chart row and the holdings. `extra` is one more card (a child's "Accounts
 * in their name"): after the holdings, or from 3xl in the side column under the charts.
 */
export function Sections({
  overview,
  actions,
  extra,
}: {
  overview: Overview;
  actions: HoldingActions;
  extra?: ReactNode;
}) {
  const wide = useMediaQuery(WIDE);
  const aside = !!extra && wide;
  return (
    <div className={GRID}>
      <InvestmentsKpis overview={overview} />
      {aside ? (
        <div className={`${SIDE_STATIC} flex flex-col gap-6`}>
          <ChartRow overview={overview} />
          {extra}
        </div>
      ) : (
        <ChartRow overview={overview} className={SIDE} />
      )}
      <HoldingsCard overview={overview} actions={actions} />
      {!aside && extra}
    </div>
  );
}

/**
 * The Split and Value cards as one row (UX review value-card §1): a size container that picks
 * its own layout by its width, so the same rule works in the main column and in the 3xl side
 * column. Both cards share the row's height. With no donut, Value takes the row alone.
 */
function ChartRow({
  overview,
  className = "",
}: {
  overview: Overview;
  className?: string;
}) {
  return (
    <div className={`${ROW_CONTAINER} ${className}`}>
      <div className={ROW[halvesOf(overview)]}>
        <SplitDonuts overview={overview} className="h-full" />
        <ValueCard overview={overview} />
      </div>
    </div>
  );
}

/** The chart row's outline while the overview loads: two donuts beside the Value card. */
export function ChartRowSkeleton({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`${ROW_CONTAINER} ${className}`}>
      <div className={ROW[2]}>
        <SplitDonutsSkeleton />
        <ValueCardSkeleton />
      </div>
    </div>
  );
}

/**
 * When the prices were last updated, under the title ("Updated at 19:23"), the ↻ that asks for
 * them now (Ruling 52), and an ⓘ naming the ones out of date. The time is plain text, never
 * announced: automatic refreshes would chatter.
 */
export function UpdatedLine({ overview }: { overview: Overview }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const now = useNow(60_000);
  if (overview.groups.length === 0) return null;
  const refresh = (
    <RefreshPricesButton nextAllowedAt={overview.next_refresh_allowed_at} />
  );
  if (!overview.prices_as_of)
    return (
      <span className="flex flex-wrap items-center gap-x-1.5">
        <span>{t("investments.updated.waiting")}</span>
        {refresh}
      </span>
    );
  const at = when(
    overview.prices_as_of,
    now,
    displayLocale(i18n.language, locale),
    locale,
  );
  const stale = overview.groups
    .flatMap((g) => g.lines)
    .filter((l) => !l.sold_out && l.price?.stale)
    .map((l) => l.instrument.symbol);
  return (
    <span className="flex flex-wrap items-center gap-x-1.5">
      <span>
        <Trans
          i18nKey={`investments.updated.${at.kind}`}
          values={at}
          components={{ time: <time dateTime={overview.prices_as_of} /> }}
        />
      </span>
      {refresh}
      {overview.stale > 0 && (
        <InfoTip
          tone="warning"
          label={t("investments.stale.label", { count: overview.stale })}
          tip={t("investments.stale.tip", {
            symbols: symbolList(stale, (list, count) =>
              t("investments.kpi.leftOut.more", { list, count }),
            ),
          })}
        />
      )}
    </span>
  );
}
