import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Child } from "@/features/children/api";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatUnits } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Select } from "@/shared/ui/Select";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { Kind, Listing } from "../api";
import { compareUnits, utcToday } from "../entryForm";
import { formatPrice, lineUnits } from "../units";
import type { Broker, ImportLot, ImportPosition, ImportPreview } from "./api";
import { lotMoney, type Owners } from "./reviewState";

/** How many lots show before "Show all". */
export const LOTS_SHOWN = 20;

/** The For select's value for the household. */
const HOUSEHOLD = "household";
const MIXED = "mixed";

type Row =
  | { kind: "lot"; lot: ImportLot }
  | { kind: "gap"; type: "opening" | "adjust"; units: string; day: string };

// From 40rem one row per lot in shared columns (subgrid); below, each lot on two lines and
// its For select under them. `contents` lets a narrow line's wrapper hand its cells to the
// wide grid.
const LIST =
  "flex flex-col [@container(min-width:40rem)]:grid [@container(min-width:40rem)]:grid-cols-[auto_auto_minmax(3rem,auto)_minmax(5rem,auto)_minmax(4rem,auto)_minmax(0,1fr)] [@container(min-width:40rem)]:gap-x-6";
const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-border py-2 text-sm [@container(min-width:40rem)]:col-span-full [@container(min-width:40rem)]:grid-cols-subgrid";
const WIDE_ONLY = "hidden [@container(min-width:40rem)]:inline";
const NARROW_ONLY = "[@container(min-width:40rem)]:hidden";
const CONTENTS = "min-w-0 [@container(min-width:40rem)]:contents";
const FIGURE =
  "text-right tabular-nums [@container(min-width:40rem)]:text-sm [@container(min-width:40rem)]:text-text";

/**
 * A line's lots under its row, oldest first as the broker wrote them, 20 then "Show all":
 * date, type, units, price and fees in the lot's currency, and, while children are on and the
 * account is the household's, who each new lot is for (and "All lots for" above, for the
 * line at once). Lots already in the account are muted, with no For. The starting units or
 * the unit edit the commit adds closes the list, muted, as the household's (or the account's
 * child's).
 */
export function LotsList({
  id,
  preview,
  position,
  lots,
  listing,
  pickers,
  children,
  accountChild,
  owners,
  onOwner,
  onOwnerAll,
}: {
  id: string;
  preview: ImportPreview;
  position: ImportPosition;
  lots: ImportLot[];
  listing: Listing | null;
  /** For selects shown: children on and the account is the household's. */
  pickers: boolean;
  children: Child[];
  /** The account's child, when it is in a child's name. */
  accountChild: Child | null;
  owners: Owners;
  onOwner: (lotKey: string, child: string | null) => void;
  onOwnerAll: (child: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const [all, setAll] = useState(false);
  // "Show all" goes away as it is pressed: focus moves to the first lot it revealed.
  const [focusMore, setFocusMore] = useState(false);
  const firstMore = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!focusMore) return;
    setFocusMore(false);
    firstMore.current?.focus();
  }, [focusMore]);
  const kind: Kind = listing?.kind ?? position.kind ?? "other";
  const broker: Broker = preview.broker;

  const rows: Row[] = lots.map((lot) => ({ kind: "lot", lot }));
  const gap = preview.reconciliation.find((r) => r.key === position.key)?.gap;
  const days = lots.map((l) => l.day).sort();
  if (gap && compareUnits(gap, "0") > 0)
    rows.push({
      kind: "gap",
      type: "opening",
      units: gap,
      day:
        days[0] ?? preview.start_day ?? preview.end_day ?? utcToday(new Date()),
    });
  else if (gap && compareUnits(gap, "0") < 0) {
    const end = preview.end_day ?? utcToday(new Date());
    const last = days[days.length - 1];
    rows.push({
      kind: "gap",
      type: "adjust",
      units: gap,
      day: last && last > end ? last : end,
    });
  }
  const shown = all ? rows : rows.slice(0, LOTS_SHOWN);
  const lastColumn = pickers || lots.some((l) => l.already) || !!accountChild;

  const fresh = lots.filter((l) => !l.already);
  const forAll = pickers && fresh.length > 0;
  const ownerOf = (l: ImportLot) => owners[l.key] ?? HOUSEHOLD;
  const allValue =
    fresh.length && fresh.every((l) => ownerOf(l) === ownerOf(fresh[0]!))
      ? ownerOf(fresh[0]!)
      : MIXED;
  const ownerOptions = [
    { value: HOUSEHOLD, label: t("investments.import.lot.household") },
    ...children.map((c) => ({ value: c.id, label: c.name })),
  ];
  const day = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Intl.DateTimeFormat(vocab, {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(y!, m! - 1, d!)));
  };
  const units = (u: string) => lineUnits(u, kind, locale);
  const money = (m: { amount: string; currency: string | null }) =>
    m.currency
      ? formatPrice(m.amount, m.currency, locale)
      : formatUnits(m.amount, locale);
  const gapOwner = accountChild?.name ?? t("investments.import.lot.household");

  return (
    <div
      id={id}
      className="flex flex-col gap-2 border-t border-border px-3 py-3 [container-type:inline-size] sm:px-4"
    >
      <ul className={LIST}>
        {/* The column labels from 40rem, and "All lots for" above the For column (on a line
            of its own below 40rem). */}
        <li
          className={`${forAll ? "flex" : "hidden"} items-center justify-end gap-x-4 pb-1 text-xs font-medium text-text-muted [@container(min-width:40rem)]:col-span-full [@container(min-width:40rem)]:grid [@container(min-width:40rem)]:grid-cols-subgrid`}
        >
          <span aria-hidden="true" className={WIDE_ONLY}>
            {t("investments.import.lot.columns.date")}
          </span>
          <span aria-hidden="true" className={WIDE_ONLY}>
            {t("investments.import.lot.columns.type")}
          </span>
          <span aria-hidden="true" className={`${WIDE_ONLY} text-right`}>
            {t("investments.import.lot.columns.units")}
          </span>
          <span aria-hidden="true" className={`${WIDE_ONLY} text-right`}>
            {t("investments.import.lot.columns.price")}
          </span>
          <span aria-hidden="true" className={`${WIDE_ONLY} text-right`}>
            {t("investments.import.lot.columns.fees")}
          </span>
          <span className="flex items-center justify-end gap-2 justify-self-end">
            {/* "All lots for" names its select at every width; without it, "For" heads
                the column. */}
            {forAll ? (
              <span aria-hidden="true">
                {t("investments.import.lot.forAll")}
              </span>
            ) : (
              pickers && (
                <span aria-hidden="true" className={WIDE_ONLY}>
                  {t("investments.import.lot.columns.for")}
                </span>
              )
            )}
            {forAll && (
              <Select
                hideLabel
                label={t("investments.import.lot.forAll")}
                className="w-40 text-text"
                value={allValue}
                onChange={(e) =>
                  onOwnerAll(
                    e.target.value === HOUSEHOLD ? null : e.target.value,
                  )
                }
                options={[
                  ...ownerOptions,
                  ...(allValue === MIXED
                    ? [
                        {
                          value: MIXED,
                          label: t("investments.import.lot.mixed"),
                          disabled: true,
                        },
                      ]
                    : []),
                ]}
              />
            )}
          </span>
        </li>
        {shown.map((row, index) => {
          const more =
            index === LOTS_SHOWN
              ? { ref: firstMore, tabIndex: -1 as const }
              : {};
          if (row.kind === "gap") {
            const type = t(`investments.import.lot.type.${row.type}`);
            return (
              <li key="gap" {...more} className={`${ROW} text-text-muted`}>
                <span className={CONTENTS}>
                  <span>{day(row.day)}</span>
                  <span className={NARROW_ONLY}> · </span>
                  <span>{type}</span>
                </span>
                <span className="text-right tabular-nums">
                  <Sensitive>{units(row.units)}</Sensitive>
                </span>
                <span className={`${WIDE_ONLY} text-right`}>—</span>
                <span className={`${WIDE_ONLY} text-right`}>—</span>
                {lastColumn && (
                  <span className="col-span-2 text-xs [@container(min-width:40rem)]:col-span-1 [@container(min-width:40rem)]:w-40 [@container(min-width:40rem)]:justify-self-end [@container(min-width:40rem)]:text-sm">
                    {pickers || accountChild ? gapOwner : ""}
                  </span>
                )}
              </li>
            );
          }
          const { lot } = row;
          const type = t(`investments.import.lot.type.${lot.type}`);
          const { price, fees } = lotMoney(broker, position, lot, listing);
          const narrowMoney = [
            price && t("investments.import.lot.at", { price: money(price) }),
            fees && t("investments.import.lot.fees", { fees: money(fees) }),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li
              key={lot.key}
              {...more}
              className={`${ROW} ${lot.already ? "text-text-muted" : "text-text"}`}
            >
              <span className={CONTENTS}>
                <span>{day(lot.day)}</span>
                <span className={NARROW_ONLY}> · </span>
                <span>{type}</span>
              </span>
              <span className="text-right tabular-nums">
                <Sensitive>{units(lot.units)}</Sensitive>
              </span>
              {narrowMoney && (
                <span
                  className={`col-span-2 text-xs text-text-muted ${NARROW_ONLY}`}
                >
                  <Sensitive>{narrowMoney}</Sensitive>
                </span>
              )}
              <span className={`${WIDE_ONLY} ${FIGURE}`}>
                {price ? <Sensitive>{money(price)}</Sensitive> : "—"}
              </span>
              <span className={`${WIDE_ONLY} ${FIGURE}`}>
                {fees ? <Sensitive>{money(fees)}</Sensitive> : "—"}
              </span>
              {lastColumn && (
                <span className="col-span-2 min-w-0 [@container(min-width:40rem)]:col-span-1 [@container(min-width:40rem)]:justify-self-end">
                  {lot.already ? (
                    <Badge>{t("investments.import.alreadyBadge")}</Badge>
                  ) : pickers ? (
                    <Select
                      hideLabel
                      label={t("investments.import.lot.forLabel", {
                        date: day(lot.day),
                        type: type.toLocaleLowerCase(i18n.language),
                        units: units(lot.units),
                      })}
                      className="w-full [@container(min-width:40rem)]:w-40"
                      value={ownerOf(lot)}
                      onChange={(e) =>
                        onOwner(
                          lot.key,
                          e.target.value === HOUSEHOLD ? null : e.target.value,
                        )
                      }
                      options={ownerOptions}
                    />
                  ) : accountChild ? (
                    <span className="text-xs text-text-muted [@container(min-width:40rem)]:text-sm">
                      {accountChild.name}
                    </span>
                  ) : null}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {!all && rows.length > LOTS_SHOWN && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setAll(true);
              setFocusMore(true);
            }}
          >
            {t("investments.import.showAll", { count: rows.length })}
          </Button>
        </div>
      )}
    </div>
  );
}
