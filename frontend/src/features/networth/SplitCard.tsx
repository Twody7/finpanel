import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { HandCoins, House, Landmark, type LucideIcon } from "lucide-react";
import { PAGE_ICONS } from "@/app/navigation";
import { useLocale } from "@/features/household/useLocale";
import { CHART_INK, CHART_SWATCH, CHART_TINT } from "@/shared/charts/colours";
import {
  Donut,
  FIGURE,
  LEGEND_ROW,
  type DonutSlice,
} from "@/shared/charts/Donut";
import { pctLabel } from "@/shared/charts/donutGeometry";
import { negate, percentOf, sign, sum } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { IconBadge } from "@/shared/ui/IconBadge";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { Item, NetWorth } from "./api";

type PartKey = "cash" | "investments" | "owned";
type Part = DonutSlice & { key: PartKey; icon: LucideIcon; tint: string };

/** Each part's colour (not the History's: one colour means one thing on the page) and icon. */
const LOOK: Record<PartKey, { fill: string; icon: LucideIcon }> = {
  cash: { fill: "fill-chart-2", icon: Landmark },
  investments: { fill: "fill-chart-5", icon: PAGE_ICONS.investments },
  owned: { fill: "fill-chart-6", icon: House },
};

/**
 * What is owned splits into Cash, Investments and Assets, as Investments' donut: a badge per
 * part, hover or tap to pick one out, and links nowhere. A part is listed when it holds
 * anything (an asset at €0.00 still lists Assets); only what is above zero is a slice, and
 * with fewer than two slices the legend stands alone. A part at zero or below, and Debts
 * (which can't be a slice), follow the slices with neutral badges, Debts under a rule. The
 * legend goes beside the donut from 30rem of the card: two figure columns need the room.
 */
export function SplitCard({
  netWorth,
  items,
  className = "",
}: {
  netWorth: NetWorth;
  items: Item[];
  className?: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const has = (side: Item["side"]) => items.some((i) => i.side === side);
  const values: Record<PartKey, string> = {
    cash: netWorth.cash,
    investments: netWorth.investments,
    owned: netWorth.owned,
  };
  const listed = (["cash", "investments", "owned"] as const).filter(
    (key) => sign(values[key]) !== 0 || (key === "owned" && has("owned")),
  );
  // An overdraft is listed, never drawn.
  const drawn = listed.filter((key) => sign(values[key]) > 0);
  const rest = listed.filter((key) => sign(values[key]) <= 0);
  const whole = sum(drawn.map((key) => values[key]));
  const slices: Part[] = drawn.map((key) => {
    const { fill, icon } = LOOK[key];
    return {
      key,
      value: values[key],
      pct: percentOf(values[key], whole),
      fill,
      swatch: CHART_SWATCH[fill]!,
      ink: CHART_INK[fill]!,
      icon,
      tint: CHART_TINT[fill]!,
    };
  });
  const debts = sign(netWorth.owed) !== 0 || has("owed");
  const money = (v: string) => formatMoney(v, netWorth.currency, locale);
  const nameOf = (key: PartKey | "debts") => t(`networth.split.${key}`);

  return (
    <Card
      as="section"
      aria-labelledby={headingId}
      className={`[container:split/inline-size] ${className}`}
    >
      <SectionHeader titleId={headingId} title={t("networth.split.title")} />
      <div className="mt-4">
        <Donut
          slices={slices}
          figureColumns={2}
          locale={locale}
          nameOf={(s) => nameOf(s.key)}
          markOf={(s, size) => (
            <IconBadge icon={s.icon} tint={s.tint} size={size} />
          )}
          figures={(s) => [
            <span key="pct" className="text-text-muted">
              {pctLabel(s.pct, locale) ?? t("investments.split.small")}
            </span>,
            <span key="amount" className="text-text">
              <Sensitive>{money(s.value)}</Sensitive>
            </span>,
          ]}
          after={
            <>
              {rest.map((key) => (
                <Row
                  key={key}
                  // No slice in the ring, so no slice's tint: neutral, as Debts'.
                  mark={<IconBadge icon={LOOK[key].icon} size="xs" />}
                  name={nameOf(key)}
                  amount={money(values[key])}
                />
              ))}
              {debts && (
                <Row
                  rule
                  mark={<IconBadge icon={HandCoins} size="xs" />}
                  name={nameOf("debts")}
                  amount={money(negate(netWorth.owed))}
                />
              )}
            </>
          }
        />
      </div>
    </Card>
  );
}

/**
 * A legend row that is no slice: a spacer where the swatch goes and none in the % column, so
 * its name and amount line up with the slices'.
 */
function Row({
  mark,
  name,
  amount,
  rule = false,
}: {
  mark: ReactNode;
  name: string;
  amount: string;
  rule?: boolean;
}) {
  return (
    <li
      className={
        rule
          ? // 32px less the rule's 1px and its 4px above leaves 27px of content, a row's 28px
            // near enough.
            "-mx-1.5 col-span-full mt-1 grid h-8 grid-cols-subgrid items-center gap-x-2 border-t border-border px-1.5 pt-1 text-sm"
          : `${LEGEND_ROW} col-span-full`
      }
    >
      <span aria-hidden="true" className="size-2.5" />
      {mark}
      <span className="truncate text-text">{name}</span>
      <span />
      <span className={`pl-3 ${FIGURE} text-text`}>
        <Sensitive>{amount}</Sensitive>
      </span>
    </li>
  );
}

/** The card's outline while the figures load: a donut and four rows, beside it from 30rem. */
export function SplitCardSkeleton({ className = "" }: { className?: string }) {
  return (
    <Card
      aria-hidden="true"
      className={`[container:split/inline-size] ${className}`}
    >
      <Skeleton className="h-5 w-16" />
      <div className="mt-4 flex flex-col items-center gap-4 [@container_split_(min-width:30rem)]:flex-row [@container_split_(min-width:30rem)]:items-start [@container_split_(min-width:30rem)]:gap-5">
        <Skeleton className="size-40 shrink-0 rounded-full" />
        <div className="flex w-full max-w-[22rem] flex-col gap-3 [@container_split_(min-width:30rem)]:min-w-[12rem]">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-4" />
          ))}
        </div>
      </div>
    </Card>
  );
}
