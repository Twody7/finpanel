import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { abs, compare, sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { InfoTip } from "@/shared/ui/InfoTip";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { Change } from "./api";
import { usePlainFigures } from "./holdingParts";
import { formatPct, isLast30, shortDay } from "./units";

/**
 * A gain is green, a fall red (owner decision, Ruling 44; the kit's default keeps a fall in
 * the body colour). Never colour alone: the amount keeps its sign, the % its arrow.
 */
export const toneOf = (direction: number) =>
  direction > 0 ? "text-success" : direction < 0 ? "text-danger" : "text-text";

/**
 * A change in value as the page and Home show it: the amount, then the market's part as a
 * smaller "▲ 2.1%" (UX review feedback-1 §4.1). The amount includes money put in or taken
 * out; the % does not, and its tooltip says how much was put in. The % takes the colour of its
 * own sign (Ruling 38): a green ▼ would contradict itself when deposits outweigh a fall.
 * Holdings with no price on the base day are in none of it (Ruling 42): the tip names how
 * many. Under Hide amounts the amount blurs; the % stays, as it gives no amount away.
 * A history that starts after the period's start keeps the period's label (Ruling 60) and
 * says the day it starts from behind an ⓘ.
 */
export function ChangeFigure({
  change,
  currency,
  size,
  period,
}: {
  change: Change;
  currency: string;
  /** "kpi" beside a band's figure; "note" in a tile's note line (Home). */
  size: "kpi" | "note";
  period: Period;
}) {
  const locale = useLocale();
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <ChangeAmount change={change}>
        {formatMoney(change.change, currency, locale, {
          signDisplay: "exceptZero",
        })}
      </ChangeAmount>
      <ChangePct
        change={change}
        currency={currency}
        size={size}
        period={period}
      />
    </span>
  );
}

/** What a change covers, as its cell is labelled: "Last 30 days" or "Since January". */
export type Period = "last30" | "year";

/**
 * Where a history that starts after the period's start (today − 30, or 31 Dec) starts:
 * "From 24 Oct" as the ⓘ's tip, the day for its name. Null with a full history.
 */
function useStart(change: Change, period: Period) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const full =
    period === "last30"
      ? isLast30(change.base_day, new Date())
      : change.base_day.endsWith("-12-31");
  if (full) return null;
  const date = shortDay(change.base_day, displayLocale(i18n.language, locale));
  return {
    tip: t("investments.change.from", { date }),
    label: t("investments.change.startsLabel", { date }),
  };
}

/** The ⓘ saying the day a shorter history starts from (Ruling 60); nothing otherwise. */
export function StartTip({
  change,
  period,
}: {
  change: Change;
  period: Period;
}) {
  const start = useStart(change, period);
  return start ? <InfoTip label={start.label} tip={start.tip} /> : null;
}

/** The amount, signed, in its tone; blurred under Hide amounts. `children` is its text. */
export function ChangeAmount({
  change,
  children,
}: {
  change: Change;
  children?: ReactNode;
}) {
  return (
    <span className={`whitespace-nowrap ${toneOf(sign(change.change))}`}>
      <Sensitive>{children}</Sensitive>
    </span>
  );
}

/**
 * The market's part, "▲ 2.1%", smaller, in the colour of its own sign; its tooltip says what
 * was put in or taken out, and how many holdings had no price on the base day. A shorter
 * history's start follows in an ⓘ (`StartTip`). With no percentage, the start and those
 * holdings share one ⓘ (or there is nothing).
 */
export function ChangePct({
  change,
  currency,
  size,
  period,
}: {
  change: Change;
  currency: string;
  size: "kpi" | "note";
  period: Period;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const plain = usePlainFigures();
  const start = useStart(change, period);
  const pct = change.pct;
  const leftOut =
    change.left_out > 0
      ? t("investments.change.leftOut", {
          count: change.left_out,
          date: shortDay(change.base_day, displayLocale(i18n.language, locale)),
        })
      : null;
  if (pct === null) {
    const notes = [start?.tip, leftOut].filter(Boolean).join(" · ");
    return notes ? (
      <InfoTip
        label={
          leftOut
            ? t("investments.change.leftOutLabel", { count: change.left_out })
            : start!.label
        }
        tip={notes}
      />
    ) : null;
  }
  const added = sign(change.added);
  const tip =
    added > 0
      ? t("investments.change.putIn", {
          amount: plain.money(change.added, currency),
        })
      : added < 0
        ? t("investments.change.takenOut", {
            amount: plain.money(abs(change.added), currency),
          })
        : t("investments.change.noFlow");
  return (
    <>
      <MarketPct
        pct={pct}
        size={size}
        tip={leftOut ? `${tip} · ${leftOut}` : tip}
      />
      {start && <InfoTip label={start.label} tip={start.tip} />}
    </>
  );
}

/**
 * The market's part as "▲ 2.1%": the sr-only up, down or unchanged word, the arrow and the %,
 * in the colour of its own sign. Under 0.05% it shows as 0.0%, unchanged, never a green ▲.
 * `ChangePct` gives it its tooltip (`tip`); the Value card's readout shows it bare, as it
 * prints what was put in beside it. Nothing for a null %.
 */
export function MarketPct({
  pct,
  size,
  tip,
}: {
  pct: string | null;
  size: "kpi" | "note";
  tip?: ReactNode;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  if (pct === null) return null;
  const shown = formatPct(abs(pct), locale, { decimals: 1 });
  const direction = pctDirection(pct);
  const content = (
    <>
      <span className="sr-only">
        {t(
          direction > 0
            ? "investments.change.up"
            : direction < 0
              ? "investments.change.down"
              : "investments.change.flat",
        )}
      </span>{" "}
      {direction !== 0 && <Arrow up={direction > 0} />}
      {shown}
    </>
  );
  return (
    <span
      className={`whitespace-nowrap font-medium tabular-nums ${
        size === "kpi" ? "text-sm" : "text-xs"
      } ${direction === 0 ? "text-text-muted" : toneOf(direction)}`}
    >
      {tip ? <InfoTip tip={tip}>{content}</InfoTip> : content}
    </span>
  );
}

/** A market % as the page reads it: up, down, or unchanged under 0.05% (what 0.0% shows). */
export const pctDirection = (pct: string | null): -1 | 0 | 1 =>
  pct === null || compare(abs(pct), "0.05") < 0 ? 0 : sign(pct);

/** ▲ or ▼ as a shape, not a font glyph (which differs per platform), sized to the text. */
export function Arrow({ up }: { up: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 8 8"
      fill="currentColor"
      className={`relative -top-px mr-0.5 inline-block size-[0.55em] ${up ? "" : "rotate-180"}`}
    >
      <path d="M4 1 7.5 7h-7z" />
    </svg>
  );
}
