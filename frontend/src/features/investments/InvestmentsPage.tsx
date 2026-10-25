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
import { SplitDonuts, SplitDonutsSkeleton, splitShown } from "./SplitDonuts";
import { StartPanel } from "./StartPanel";
import { symbolList, when } from "./units";

/**
 * Below 1800px the sections stack in reading order: figures, split, holdings. From 3xl, two
 * columns: the figures, then the holdings, on the left; the split in a side column across
 * both rows, kept in view while the holdings scroll (a summary beside the list it sums up,
 * not its peer). The second row is `1fr`, so the tall split never stretches the figures.
 */
export const GRID =
  "grid grid-cols-1 gap-6 3xl:grid-cols-[minmax(0,1fr)_36rem] 3xl:grid-rows-[auto_1fr]";
export const SIDE =
  "3xl:sticky 3xl:top-6 3xl:col-start-2 3xl:row-span-2 3xl:row-start-1 3xl:self-start";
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
          <div className={SIDE}>
            <SplitDonutsSkeleton />
          </div>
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
 * The figures, the split and the holdings. `extra` is one more card (a child's "Accounts in
 * their name"): after the holdings, or from 3xl in the side column under the split.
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
  // With nothing to split, one column at every width.
  const split = splitShown(overview);
  const wide = useMediaQuery(WIDE);
  const aside = split && !!extra && wide;
  return (
    <div className={split ? GRID : "grid grid-cols-1 gap-6"}>
      <InvestmentsKpis overview={overview} />
      {aside ? (
        <div className={`${SIDE} flex flex-col gap-6`}>
          <SplitDonuts overview={overview} />
          {extra}
        </div>
      ) : (
        split && <SplitDonuts overview={overview} className={SIDE} />
      )}
      <HoldingsCard overview={overview} actions={actions} />
      {!aside && extra}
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
