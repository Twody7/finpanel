import { useId, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { currentMonth, monthLabel } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { netTone } from "@/shared/tone";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";
import type { TrackerFigures } from "./api";
import { hasBars, TrackerChart } from "./TrackerChart";

/** A figure inside the notes line's sentence, blurred by Hide amounts. */
function NoteAmount({ children }: { children?: ReactNode }) {
  return (
    <span className="tabular-nums">
      <Sensitive>{children}</Sensitive>
    </span>
  );
}

/**
 * The tracker page's figures and chart (UX §2.3): the period as its title, the totals its
 * kind has (Earned, Spent, or In · Out · Result), the chart, and a line for what the totals
 * leave out (entries without a date on All time, pending entries, other currencies). While
 * another period loads the previous one stays, faded and marked busy.
 *
 * A tracker followed by its total (`breakdown` given) is titled "Total so far" and shows its
 * breakdown by category in the chart's place; its figures hold every entry, dated or not.
 */
export function FiguresCard({
  name,
  figures,
  currency,
  busy,
  breakdown,
}: {
  name: string;
  figures: TrackerFigures;
  currency: string;
  busy: boolean;
  /** The by-category breakdown that replaces the chart, for a tracker followed by its total. */
  breakdown?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const titleId = useId();
  const now = currentMonth();
  const year = figures.period === "all" ? null : Number(figures.period);
  const total = breakdown !== undefined;
  const title = total
    ? t("trackers.total.title")
    : year === null
      ? t("trackers.chart.all")
      : String(year) === now.slice(0, 4)
        ? t("trackers.chart.yearSoFar", { year })
        : t("trackers.chart.year", { year });
  const money = (v: string | null | undefined, signed = false) =>
    formatMoney(v ?? "0", currency, locale, {
      signDisplay: signed ? "exceptZero" : "auto",
    });
  const stat = (label: string, v: string | null | undefined) => (
    <Stat
      key={label}
      fit
      label={label}
      value={<Sensitive>{money(v)}</Sensitive>}
    />
  );
  const stats =
    figures.kind === "in"
      ? [stat(t("trackers.figures.earned"), figures.earned)]
      : figures.kind === "out"
        ? [stat(t("trackers.figures.spent"), figures.spent)]
        : [
            stat(t("trackers.figures.in"), figures.money_in),
            stat(t("trackers.figures.out"), figures.money_out),
            <Stat
              key="result"
              fit
              label={t("trackers.figures.result")}
              value={
                // The sign says it too: the colour is never the only cue.
                <span className={netTone(figures.result ?? "0")}>
                  <Sensitive>{money(figures.result, true)}</Sensitive>
                </span>
              }
            />,
          ];
  const legend = !total && figures.kind === "both" && hasBars(figures) && (
    <div
      data-testid="tracker-legend"
      aria-hidden="true"
      className="flex items-center gap-4 text-xs text-text-muted"
    >
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-chart-3" />
        {t("trackers.chart.in")}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-chart-1" />
        {t("trackers.chart.out")}
      </span>
    </div>
  );
  const fade = `transition-opacity ${busy ? "opacity-60" : ""}`;

  return (
    <section
      aria-labelledby={titleId}
      aria-busy={busy}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
      data-tour="trackers.figures"
    >
      <SectionHeader
        titleId={titleId}
        title={total ? title : <span aria-live="polite">{title}</span>}
        description={
          !total && year === null && figures.first_month
            ? t("trackers.chart.since", {
                month: monthLabel(figures.first_month, vocab, "short"),
              })
            : undefined
        }
        actions={legend || undefined}
      />
      <dl
        data-testid="tracker-figures"
        className={`flex flex-wrap gap-x-8 gap-y-3 ${fade}`}
      >
        {stats}
      </dl>
      <div className={fade}>
        {total ? (
          breakdown
        ) : (
          <TrackerChart
            figures={figures}
            name={name}
            currency={currency}
            currentMonth={now}
          />
        )}
      </div>
      <p className="flex min-h-4 flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
        {!total && year === null && figures.undated > 0 && (
          // On All time only: a year holds none of them.
          <span>
            {t(
              figures.kind === "both"
                ? "trackers.notes.undatedBoth"
                : "trackers.notes.undated",
              { count: figures.undated },
            )}
          </span>
        )}
        {sign(figures.pending_total) !== 0 && (
          <span>
            <Trans
              i18nKey="trackers.notes.pending"
              values={{ amount: money(figures.pending_total) }}
              components={{ amount: <NoteAmount /> }}
            />
          </span>
        )}
        {figures.other_currency > 0 && (
          <span>
            {t("expenses.summary.otherCurrency", {
              count: figures.other_currency,
            })}
          </span>
        )}
      </p>
    </section>
  );
}
