import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import { useInvestmentsPageOn } from "@/features/investments/api";
import { CHART_INK as INK } from "@/shared/charts/colours";
import {
  arcAngles,
  labelAt,
  pctLabel,
  sector,
  sliceLabel,
} from "@/shared/charts/donutGeometry";
import { negate, percentOf, sign, sum } from "@/shared/decimal";
import { formatMoney } from "@/shared/format";
import { Card, SectionHeader } from "@/shared/ui/Card";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import type { Item, NetWorth } from "./api";

type Part = {
  key: "cash" | "investments" | "owned";
  value: string;
  /** Where the part is managed; none for things owned, which are on this page. */
  to: string | null;
  fill: string;
  swatch: string;
};

/**
 * What is owned splits into Cash, Investments and Things you own, as a donut and a list; Debts
 * can't be a slice, so they close the list under a rule. Each part links where it is managed.
 * A part is listed when it holds anything (a debt item at €0.00 still lists Debts); only what
 * is above zero is a slice, and with fewer than two slices the list stands alone. Hues are
 * not the History's: one colour means one thing on the page.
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
  const investmentsOn = useInvestmentsPageOn();
  const has = (side: Item["side"]) => items.some((i) => i.side === side);
  const parts: Part[] = [
    {
      key: "cash" as const,
      value: netWorth.cash,
      to: "/admin/accounts",
      fill: "fill-chart-2",
      swatch: "bg-chart-2",
      shown: sign(netWorth.cash) !== 0,
    },
    {
      key: "investments" as const,
      value: netWorth.investments,
      to: investmentsOn ? "/investments" : null,
      fill: "fill-chart-5",
      swatch: "bg-chart-5",
      shown: sign(netWorth.investments) !== 0,
    },
    {
      key: "owned" as const,
      value: netWorth.owned,
      to: null,
      fill: "fill-chart-6",
      swatch: "bg-chart-6",
      shown: sign(netWorth.owned) !== 0 || has("owned"),
    },
  ].filter((p) => p.shown);
  const debts = sign(netWorth.owed) !== 0 || has("owed");
  // An overdraft is listed, never drawn.
  const slices = parts.filter((p) => sign(p.value) > 0);
  const whole = sum(slices.map((s) => s.value));
  const pctOf = (p: Part) => percentOf(p.value, whole);
  const angles = arcAngles(slices.map((s) => s.value));
  const money = (v: string) => formatMoney(v, netWorth.currency, locale);
  const nameOf = (key: Part["key"] | "debts") => t(`networth.split.${key}`);

  return (
    <Card as="section" aria-labelledby={headingId} className={className}>
      <SectionHeader titleId={headingId} title={t("networth.split.title")} />
      <div className="mt-4 [container-type:inline-size]">
        <div className="flex flex-col items-center gap-4 [@container(min-width:26rem)]:flex-row [@container(min-width:26rem)]:gap-6">
          {slices.length >= 2 && (
            <svg
              aria-hidden="true"
              viewBox="0 0 100 100"
              className="size-36 shrink-0 [@container(min-width:26rem)]:size-40"
            >
              {slices.map((s, i) => (
                <path
                  key={s.key}
                  d={sector(angles[i]!.start, angles[i]!.end)}
                  className={`stroke-surface ${s.fill}`}
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                >
                  {/* A slice too small for its % on it says it on hover. */}
                  <title>
                    {t("networth.split.sliceTitle", {
                      name: nameOf(s.key),
                      pct:
                        pctLabel(pctOf(s), locale) ??
                        t("investments.split.small"),
                    })}
                  </title>
                </path>
              ))}
              {slices.map((s, i) => {
                const label = sliceLabel(pctOf(s), locale);
                if (!label) return null;
                const at = labelAt(angles[i]!.start, angles[i]!.end);
                return (
                  <text
                    key={s.key}
                    x={at.x}
                    y={at.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={6.875}
                    className={`pointer-events-none font-semibold tabular-nums ${INK[s.fill]}`}
                  >
                    {label}
                  </text>
                );
              })}
            </svg>
          )}
          <ul className="grid w-full max-w-sm grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2 [@container(min-width:26rem)]:max-w-none [@container(min-width:26rem)]:flex-1">
            {parts.map((p) => (
              <li
                key={p.key}
                className="col-span-full grid min-h-8 grid-cols-subgrid items-center text-sm"
              >
                <span
                  aria-hidden="true"
                  className={`size-2.5 rounded-full ${p.swatch}`}
                />
                {p.to ? (
                  <AppLink to={p.to} className="link justify-self-start">
                    {nameOf(p.key)}
                  </AppLink>
                ) : (
                  <span className="text-text">{nameOf(p.key)}</span>
                )}
                <Amount>{money(p.value)}</Amount>
              </li>
            ))}
            {debts && (
              <li className="col-span-full mt-1 grid min-h-8 grid-cols-subgrid items-center border-t border-border pt-1 text-sm">
                {/* A spacer where the swatch goes: debts are no slice. */}
                <span aria-hidden="true" className="size-2.5" />
                <span className="text-text">{nameOf("debts")}</span>
                <Amount>{money(negate(netWorth.owed))}</Amount>
              </li>
            )}
          </ul>
        </div>
      </div>
    </Card>
  );
}

function Amount({ children }: { children: string }) {
  return (
    <span className="pl-4 text-right font-medium tabular-nums text-text">
      <Sensitive>{children}</Sensitive>
    </span>
  );
}

/** The card's outline while the figures load: a donut and four rows. */
export function SplitCardSkeleton({ className = "" }: { className?: string }) {
  return (
    <Card aria-hidden="true" className={className}>
      <Skeleton className="h-5 w-16" />
      <div className="mt-4 [container-type:inline-size]">
        <div className="flex flex-col items-center gap-4 [@container(min-width:26rem)]:flex-row [@container(min-width:26rem)]:gap-6">
          <Skeleton className="size-36 shrink-0 rounded-full [@container(min-width:26rem)]:size-40" />
          <div className="flex w-full max-w-sm flex-col gap-3 [@container(min-width:26rem)]:max-w-none [@container(min-width:26rem)]:flex-1">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-4" />
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}
