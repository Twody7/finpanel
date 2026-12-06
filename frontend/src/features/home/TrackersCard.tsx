import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { PAGE_ICONS } from "@/app/navigation";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { useTrackerFigures, type Tracker } from "@/features/trackers/api";
import { formatMoney } from "@/shared/format";
import { netTone } from "@/shared/tone";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";

/** Trackers listed on Home; the rest are one link away. */
export const TRACKERS_SHOWN = 5;

/**
 * Each active tracker's total since it started (All time, as its page opens): Earned for a
 * money-in tracker, Spent for a money-out one, the Result for one with both, with what came
 * in and went out beside it. The name opens the tracker. A list beside the twelve months'
 * chart; tiles in a full-width card.
 */
export function TrackersCard({ trackers }: { trackers: Tracker[] }) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} flex h-full flex-col [container-type:inline-size]`}
    >
      <SectionHeader
        titleId={headingId}
        title={t("home.trackers.title")}
        icon={PAGE_ICONS.trackers}
        actions={
          <span className="text-sm text-text-muted">
            {t("home.trackers.allTime")}
          </span>
        }
        className="px-4 pt-4 sm:px-5"
      />
      <ul className="mt-2 divide-y divide-border border-t border-border [@container(min-width:56rem)]:grid [@container(min-width:56rem)]:grid-cols-2 [@container(min-width:56rem)]:gap-x-6 [@container(min-width:56rem)]:divide-y-0 [@container(min-width:56rem)]:px-1 [@container(min-width:80rem)]:grid-cols-3">
        {trackers.slice(0, TRACKERS_SHOWN).map((tr) => (
          <TrackerRow key={tr.id} tracker={tr} />
        ))}
      </ul>
      {trackers.length > TRACKERS_SHOWN && (
        <div className="mt-auto border-t border-border px-4 py-3 sm:px-5">
          <AppLink to="/admin/trackers" className="link text-sm">
            {t("home.trackers.viewAll", { count: trackers.length })}
          </AppLink>
        </div>
      )}
    </section>
  );
}

function TrackerRow({ tracker }: { tracker: Tracker }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const currency = useHousehold().data?.base_currency ?? "EUR";
  const figures = useTrackerFigures(tracker.id, "all");
  const f = figures.data;
  const money = (v: string | null | undefined, signed = false) =>
    formatMoney(v ?? "0", currency, locale, {
      signDisplay: signed ? "exceptZero" : "auto",
    });

  const label =
    tracker.kind === "in"
      ? t("trackers.figures.earned")
      : tracker.kind === "out"
        ? t("trackers.figures.spent")
        : t("trackers.figures.result");

  let value;
  if (figures.isPending)
    value = (
      <span
        aria-hidden="true"
        className="block h-6 w-24 animate-pulse rounded-sm bg-surface-subtle"
      />
    );
  else if (!f) value = "—";
  else if (f.kind === "in") value = <Sensitive>{money(f.earned)}</Sensitive>;
  else if (f.kind === "out") value = <Sensitive>{money(f.spent)}</Sensitive>;
  else
    value = (
      // The sign says it too: the colour is never the only cue.
      <span className={netTone(f.result ?? "0")}>
        <Sensitive>{money(f.result, true)}</Sensitive>
      </span>
    );

  return (
    <li className="flex items-start justify-between gap-4 px-4 py-3 sm:px-5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <AppLink
          to={`/trackers/${tracker.id}`}
          className="link truncate text-sm font-medium"
        >
          {tracker.name}
        </AppLink>
        <span className="text-xs text-text-muted">
          {label}
          {f?.kind === "both" && (
            <>
              {" · "}
              {t("trackers.figures.in")}{" "}
              <span className="tabular-nums">
                <Sensitive>{money(f.money_in)}</Sensitive>
              </span>
              {" · "}
              {t("trackers.figures.out")}{" "}
              <span className="tabular-nums">
                <Sensitive>{money(f.money_out)}</Sensitive>
              </span>
            </>
          )}
        </span>
      </div>
      <span className="shrink-0 whitespace-nowrap text-lg font-semibold tabular-nums text-text">
        {value}
      </span>
    </li>
  );
}
