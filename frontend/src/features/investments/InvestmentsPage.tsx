import { useMemo, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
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
import { useRailSpace } from "./railFit";
import { RecentActivity, RecentActivitySkeleton } from "./RecentActivity";
import { KrakenSync, krakenState } from "./KrakenSync";
import { RefreshPricesButton } from "./RefreshPricesButton";
import { SplitDonuts, SplitDonutsSkeleton, splitShown } from "./SplitDonuts";
import { StartPanel } from "./StartPanel";
import { symbolList, when } from "./units";

/**
 * Below 1800px the sections stack in reading order: figures, the split beside Recent activity
 * (`ROW`, as on a child's page), holdings. From 3xl, two columns: the figures, then the
 * holdings, on the left, never wider than their content (70rem); the rest of the width goes
 * to a side column across both rows, the split above Recent activity, kept in view while the
 * holdings scroll (a summary beside the list it sums up, not its peer). The second row is
 * `1fr`, so the tall side column never stretches the figures.
 */
export const GRID =
  "grid grid-cols-1 gap-6 3xl:grid-cols-[minmax(0,70rem)_minmax(36rem,1fr)] 3xl:grid-rows-[auto_1fr]";
export const SIDE =
  "3xl:sticky 3xl:top-6 3xl:col-start-2 3xl:row-span-2 3xl:row-start-1 3xl:self-start";
/**
 * The left column's items: at 3xl never stretched by a taller side column, so their height
 * is their own, which is what Recent activity's length is measured against.
 */
const LEFT = "min-w-0 3xl:self-start";
/** How many buys and sales the household's Recent activity fetches, to list what fits. */
const RECENT_FETCHED = 20;
/**
 * A child's row (Ruling 64): the split and what goes beside it, half and half once the row is
 * 44rem wide, stacked below. The row decides by its own width (`ROW_CONTAINER`), as the split
 * does inside; `minmax(0,1fr)` so a long name never widens a column.
 */
export const ROW_CONTAINER = "[container-type:inline-size]";
export const ROW =
  "grid grid-cols-1 gap-6 [@container(min-width:44rem)]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]";
/** The household's row: `ROW` below 3xl, and from 3xl one column in the side column. */
const RAIL = `${ROW} 3xl:flex 3xl:flex-col`;
/** Recent activity alone (nothing to split): full width below 3xl. */
const RAIL_ALONE = "grid grid-cols-1 gap-6 3xl:flex 3xl:flex-col";

/**
 * The household's investments: what its holdings are worth today and how that moved, how it
 * splits by kind and by holding, and every holding grouped by kind with the accounts it is
 * held in. The cash at brokers and exchanges is edited on Admin → Accounts. Children's
 * holdings never appear here.
 */
/** The page's heading: where focus goes once Kraken is connected from the empty page. */
const TITLE_ID = "investments-title";
const focusTitle = () =>
  setTimeout(() => document.getElementById(TITLE_ID)?.focus(), 0);

export function InvestmentsPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("investments.title"));
  const overview = useOverview();
  const [request, setRequest] = useState<HoldingRequest | null>(null);
  const actions: HoldingActions = useMemo(
    () => ({
      trade: () => setRequest({ mode: "trade" }),
      importFrom: () => setRequest({ mode: "import" }),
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
        titleId={TITLE_ID}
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
          <div className={LEFT}>
            <InvestmentsKpisSkeleton />
          </div>
          <div className={`${SIDE} ${ROW_CONTAINER}`}>
            <div className={RAIL}>
              <SplitDonutsSkeleton />
              <RecentActivitySkeleton />
            </div>
          </div>
          <div className={LEFT}>
            <HoldingsCardSkeleton />
          </div>
        </div>
      ) : data.groups.length === 0 ? (
        <StartPanel
          onTrade={actions.trade}
          onImport={actions.importFrom}
          onKrakenConnected={focusTitle}
        />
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
 * The figures, the split and the holdings. A child's page passes `beside` (right of the split:
 * recent activity) and `below` (a full-width card after the holdings: their accounts). The
 * split and `beside` share a full-width row (`ROW`) at every width, stretched to one height;
 * with no split, `beside` fills the row alone. In one column the order is the DOM's: split,
 * beside, holdings, below. Without either, the household's layout (`GRID`): the split and
 * the household's Recent activity share a row, and from 3xl the side column, where Recent
 * lists as many whole rows as end it level with the holdings; below 3xl, beside the split, as
 * many as fill the split's height (`useRailSpace`).
 */
export function Sections({
  overview,
  actions,
  beside,
  below,
}: {
  overview: Overview;
  actions: HoldingActions;
  beside?: ReactNode;
  below?: ReactNode;
}) {
  // With nothing to split, one column at every width.
  const split = splitShown(overview);
  if (beside || below)
    return (
      <div className="grid grid-cols-1 gap-6">
        <InvestmentsKpis overview={overview} />
        {split ? (
          <div className={ROW_CONTAINER}>
            <div className={ROW}>
              <SplitDonuts overview={overview} className="h-full" />
              {beside}
            </div>
          </div>
        ) : (
          beside
        )}
        <HoldingsCard overview={overview} actions={actions} />
        {below}
      </div>
    );
  return <HouseholdSections overview={overview} actions={actions} />;
}

function HouseholdSections({
  overview,
  actions,
}: {
  overview: Overview;
  actions: HoldingActions;
}) {
  const split = splitShown(overview);
  const rail = useRailSpace(split);
  return (
    <div className={GRID}>
      <div ref={rail.first} className={LEFT}>
        <InvestmentsKpis overview={overview} />
      </div>
      <div className={`${SIDE} ${ROW_CONTAINER}`}>
        <div ref={rail.rail} className={split ? RAIL : RAIL_ALONE}>
          {split && <SplitDonuts overview={overview} className="h-full" />}
          <RecentActivity
            overview={overview}
            limit={RECENT_FETCHED}
            space={rail.space}
            give={rail.give}
            named
          />
        </div>
      </div>
      <div ref={rail.last} className={LEFT}>
        <HoldingsCard overview={overview} actions={actions} />
      </div>
    </div>
  );
}

/**
 * When the prices were last updated, under the title ("Updated at 19:23"), then when Kraken
 * last synced ("· Kraken 19:20", or what is wrong with it), the ↻ that asks for both now
 * (Rulings 52, 96), and an ⓘ naming the prices out of date. The times are plain text, never
 * announced: automatic refreshes would chatter.
 */
export function UpdatedLine({ overview }: { overview: Overview }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const now = useNow(60_000);
  if (overview.groups.length === 0) return null;
  const kraken = krakenState(overview.exchanges);
  const krakenPart = kraken && (
    <>
      <span aria-hidden="true">·</span>
      <KrakenSync state={kraken} />
    </>
  );
  const refresh = (
    <RefreshPricesButton
      nextAllowedAt={overview.next_refresh_allowed_at}
      // A refused key is skipped until it is replaced (Ruling 105): the ↻ doesn't sync it.
      kraken={overview.exchanges.some(
        (e) => e.connected && e.last_sync_status !== "credentials",
      )}
    />
  );
  if (!overview.prices_as_of)
    return (
      <span className="flex flex-wrap items-center gap-x-1.5">
        <span>{t("investments.updated.waiting")}</span>
        {krakenPart}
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
      {krakenPart}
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
