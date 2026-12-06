import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ArrowUpDown,
  Upload,
} from "lucide-react";
import {
  useAccounts,
  useArchivedAccounts,
} from "@/features/accounts/useAccounts";
import { Button } from "@/shared/ui/Button";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { Select } from "@/shared/ui/Select";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import type { Line, Overview } from "./api";
import type { HoldingActions } from "./HoldingDialog";
import { useOwner } from "./owner";
import { HoldingGroup, SUBGRID, WIDE_GRID } from "./HoldingGroup";
import { HoldingView } from "./HoldingView";
import {
  firstDirection,
  ORDER_OPTIONS,
  orderLines,
  orderValue,
  parseOrder,
  useHoldingOrder,
  type HoldingOrder,
  type OrderDir,
  type OrderKey,
} from "./holdingOrder";
import { KINDS, PRICE_HEADER_INSET } from "./units";

/** The id of the Holdings heading, where focus goes when the line it came from is gone. */
export const HOLDINGS_HEADING_ID = "investments-holdings";

const HEADER_ROW = `sr-only [@container(min-width:52rem)]:not-sr-only [@container(min-width:52rem)]:px-5 [@container(min-width:52rem)]:pb-2 [@container(min-width:52rem)]:text-xs [@container(min-width:52rem)]:font-medium [@container(min-width:52rem)]:text-text-muted ${SUBGRID}`;

/**
 * Every holding in one table, so Units, Price and Value line up across the kinds: one row
 * group per kind (ETFs, Stocks, Funds, Crypto, Other), in that order. Within each, the lines
 * follow the order chosen (Ruling 47): a header click from 52rem, the "Order by" select
 * below, the same order for every kind, remembered per browser; value, largest first, until
 * someone picks another. Lines with no value and lines sold out stay last. Trade, the page's
 * one primary action, sits in the card's header, next to what it changes, with Import (a
 * broker's export) on its left on the household's page. One DOM at every
 * width; the table decides its layout by its own width.
 */
export function HoldingsCard({
  overview,
  actions,
  className = "",
}: {
  overview: Overview;
  actions: HoldingActions;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  // Open accounts only: a line's account missing from them is archived.
  const open = useAccounts().data;
  const isArchived = (id: string) => !!open && !open.some((a) => a.id === id);
  // Kraken's accounts, archived ones too (every account is in that list): their units come
  // from Kraken (Ruling 94), and the line says so.
  const every = useArchivedAccounts().data ?? open;
  const isExchange = (id: string) =>
    !!every?.some((a) => a.id === id && a.kind === "exchange");
  const [order, setOrder] = useHoldingOrder();
  // The import is the household's (Ruling 73): never on a child's page.
  const owner = useOwner();
  const importFrom = owner ? undefined : actions.importFrom;
  // A header click is announced; the select's own value is spoken already.
  const [announced, setAnnounced] = useState("");
  const groups = KINDS.flatMap((kind) =>
    overview.groups.filter((g) => g.kind === kind),
  ).map((g) => ({ ...g, lines: orderLines(g.lines, order, i18n.language) }));
  // The line whose view is open, by its instrument. It follows the overview while the line is
  // listed (a unit edit's save waits for the overview's refetch, so the view shows what was
  // saved), and keeps its last copy once it isn't.
  const [viewing, setViewing] = useState<Line>();
  const listedView =
    viewing &&
    overview.groups
      .flatMap((g) => g.lines)
      .find((l) => l.instrument.id === viewing.instrument.id);
  const viewLine = listedView ?? viewing;
  useEffect(() => {
    if (listedView && listedView !== viewing) setViewing(listedView);
  }, [listedView, viewing]);
  // Each line's opener, by instrument id: where focus goes back once its view has closed. A
  // line no longer listed gives it to the Holdings heading.
  const openers = useRef(new Map<string, HTMLButtonElement>());
  const returnFocusTo = (id: string) => () => {
    const opener = openers.current.get(id);
    if (opener?.isConnected) opener.focus();
    else document.getElementById(HOLDINGS_HEADING_ID)?.focus();
  };
  const optionLabel = (o: HoldingOrder) =>
    t(`investments.holdings.order.${orderValue(o)}`);
  const orderBy = (key: OrderKey) => {
    const next: HoldingOrder =
      order.key === key
        ? { key, dir: order.dir === "asc" ? "desc" : "asc" }
        : { key, dir: firstDirection(key) };
    setOrder(next);
    setAnnounced(optionLabel(next));
  };
  return (
    <HoldingsFrame
      className={className}
      action={
        <>
          {importFrom && (
            <ImportButton onClick={importFrom} tour="investments.import" />
          )}
          <TradeButton
            onClick={actions.trade}
            tour={owner ? "children.trade" : "investments.trade"}
          />
        </>
      }
    >
      {/* The container both the select's row and the table decide their layout by. */}
      <div className="[container-type:inline-size]">
        <div className="flex justify-end px-4 pb-3 sm:px-5 [@container(min-width:52rem)]:hidden">
          <Select
            hideLabel
            label={t("investments.holdings.order.label")}
            className="w-56"
            value={orderValue(order)}
            onChange={(e) => setOrder(parseOrder(e.target.value))}
            options={ORDER_OPTIONS.map((value) => ({
              value,
              label: optionLabel(parseOrder(value)),
            }))}
          />
        </div>
        <div role="table" aria-labelledby={HOLDINGS_HEADING_ID}>
          <div className={WIDE_GRID}>
            <div role="rowgroup" className={SUBGRID}>
              <div role="row" className={HEADER_ROW}>
                {COLUMN_HEADERS.map(({ column, key, align, inset }) =>
                  key ? (
                    <OrderHeader
                      key={column}
                      label={t(`investments.holdings.columns.${column}`)}
                      align={align}
                      inset={inset}
                      active={order.key === key ? order.dir : null}
                      onClick={() => orderBy(key)}
                    />
                  ) : (
                    <div key={column} role="columnheader" className={align}>
                      {/* The ordering buttons' height, so every label sits on one line. */}
                      <span className="inline-flex h-6 items-center">
                        {t(`investments.holdings.columns.${column}`)}
                      </span>
                    </div>
                  ),
                )}
              </div>
            </div>
            {groups.map((group) => (
              <HoldingGroup
                key={group.kind}
                group={group}
                currency={overview.currency}
                onBuy={actions.buy}
                onSell={actions.sell}
                onMenu={actions.menu}
                onRelist={actions.relist}
                onView={setViewing}
                openers={openers.current}
                isArchived={isArchived}
                isExchange={isExchange}
              />
            ))}
          </div>
        </div>
        <div role="status" aria-live="polite" className="sr-only">
          {announced}
        </div>
      </div>
      {viewLine && (
        <HoldingView
          key={viewLine.instrument.id}
          line={viewLine}
          currency={overview.currency}
          isArchived={isArchived}
          isExchange={isExchange}
          onClose={() => setViewing(undefined)}
          returnFocus={returnFocusTo(viewLine.instrument.id)}
        />
      )}
    </HoldingsFrame>
  );
}

const COLUMN_HEADERS: {
  column: "holding" | "units" | "price" | "value" | "actions";
  key: OrderKey | null;
  align: string;
  inset?: string;
}[] = [
  { column: "holding", key: "name", align: "" },
  { column: "units", key: "units", align: "text-right" },
  {
    column: "price",
    key: "price",
    align: "text-right",
    inset: PRICE_HEADER_INSET,
  },
  { column: "value", key: "value", align: "text-right" },
  { column: "actions", key: null, align: "text-right" },
];

/**
 * A header that orders the lines by its column, from 52rem (the button is gone while the
 * table is stacked, so the sr-only header row holds no hidden tab stop: the select is the
 * control there). The active column always shows its arrow; the others show ⇅ on hover or
 * focus, in a space kept for it. Right-aligned columns put the arrow before the label, so the
 * label stays flush with the figures. `aria-sort` says the state; the name is the label.
 */
function OrderHeader({
  label,
  align,
  inset = "",
  active,
  onClick,
}: {
  label: string;
  align: string;
  inset?: string;
  active: OrderDir | null;
  onClick: () => void;
}) {
  const Icon =
    active === "asc" ? ArrowUp : active === "desc" ? ArrowDown : ArrowUpDown;
  const icon = (
    <Icon
      aria-hidden="true"
      className={`h-3.5 w-3.5 shrink-0 ${
        active
          ? ""
          : "text-text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      }`}
    />
  );
  const before = align === "text-right";
  return (
    <div
      role="columnheader"
      aria-sort={
        active ? (active === "asc" ? "ascending" : "descending") : undefined
      }
      className={`${align} ${inset}`}
    >
      <span className="[@container(min-width:52rem)]:hidden">{label}</span>
      <button
        type="button"
        onClick={onClick}
        className={`group -mx-1 hidden h-6 items-center gap-1 rounded px-1 transition-colors hover:text-text [@container(min-width:52rem)]:inline-flex ${
          active ? "text-text" : ""
        }`}
      >
        {before && icon}
        {label}
        {!before && icon}
      </button>
    </div>
  );
}

/** Trade: the page's one primary action, in the Holdings header and the empty state. ⇅, not
 *  ⇄, which means a transfer in Expenses. */
export function TradeButton({
  onClick,
  tour,
}: {
  onClick: () => void;
  /** The guided tour's hook (`data-tour`). */
  tour?: string;
}) {
  const { t } = useTranslation();
  return (
    <Button
      icon={<ArrowDownUp aria-hidden="true" className="h-4 w-4" />}
      onClick={onClick}
      data-tour={tour}
    >
      {t("investments.holdings.trade")}
    </Button>
  );
}

/** Import: a broker's export, as a one-time start (Ruling 81); left of Trade, secondary. */
export function ImportButton({
  onClick,
  tour,
}: {
  onClick: () => void;
  /** The guided tour's hook (`data-tour`). */
  tour?: string;
}) {
  const { t } = useTranslation();
  return (
    <Button
      variant="secondary"
      icon={<Upload aria-hidden="true" className="h-4 w-4" />}
      onClick={onClick}
      data-tour={tour}
    >
      {t("investments.import.button")}
    </Button>
  );
}

/** The card and its header, shared by the table and its loading state. */
function HoldingsFrame({
  action,
  className,
  children,
}: {
  action?: ReactNode;
  className: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section
      aria-labelledby={HOLDINGS_HEADING_ID}
      className={`${CARD} min-w-0 overflow-hidden ${className}`}
    >
      <SectionHeader
        className="p-4 sm:p-5"
        titleId={HOLDINGS_HEADING_ID}
        headingTabIndex={-1}
        title={t("investments.holdings.title")}
        actions={action}
      />
      {children}
    </section>
  );
}

export function HoldingsCardSkeleton() {
  return (
    <HoldingsFrame className="">
      <div className="px-4 pb-4 sm:px-5 sm:pb-5">
        <TableSkeleton rows={4} />
      </div>
    </HoldingsFrame>
  );
}
