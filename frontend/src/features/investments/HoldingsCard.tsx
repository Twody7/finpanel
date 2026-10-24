import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownUp } from "lucide-react";
import { useAccounts } from "@/features/accounts/useAccounts";
import { Button } from "@/shared/ui/Button";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import type { Overview } from "./api";
import type { HoldingActions } from "./HoldingDialog";
import { HoldingGroup, SUBGRID, WIDE_GRID } from "./HoldingGroup";
import { KINDS } from "./units";

/** The id of the Holdings heading, where focus goes when the line it came from is gone. */
export const HOLDINGS_HEADING_ID = "investments-holdings";

const HEADER_ROW = `sr-only [@container(min-width:52rem)]:not-sr-only [@container(min-width:52rem)]:px-5 [@container(min-width:52rem)]:pb-2 [@container(min-width:52rem)]:text-xs [@container(min-width:52rem)]:font-medium [@container(min-width:52rem)]:text-text-muted ${SUBGRID}`;

/**
 * Every holding in one table, so Units, Price and Value line up across the kinds: one row
 * group per kind (ETFs, Stocks, Funds, Crypto, Other), each line's largest value first and
 * never-priced lines last, as the server orders them. Trade, the page's one primary action,
 * sits in the card's header, next to what it changes. One DOM at every width; the table
 * decides its layout by its own width.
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
  const { t } = useTranslation();
  // Open accounts only: a line's account missing from them is archived.
  const open = useAccounts().data;
  const isArchived = (id: string) => !!open && !open.some((a) => a.id === id);
  const groups = KINDS.flatMap((kind) =>
    overview.groups.filter((g) => g.kind === kind),
  );
  const columns = [
    ["holding", ""],
    ["units", "text-right"],
    ["price", "text-right"],
    ["value", "text-right"],
    ["actions", "text-right"],
  ] as const;
  return (
    <HoldingsFrame
      className={className}
      action={<TradeButton onClick={actions.trade} />}
    >
      <div
        role="table"
        aria-labelledby={HOLDINGS_HEADING_ID}
        className="[container-type:inline-size]"
      >
        <div className={WIDE_GRID}>
          <div role="rowgroup" className={SUBGRID}>
            <div role="row" className={HEADER_ROW}>
              {columns.map(([key, align]) => (
                <span key={key} role="columnheader" className={align}>
                  {t(`investments.holdings.columns.${key}`)}
                </span>
              ))}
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
              isArchived={isArchived}
            />
          ))}
        </div>
      </div>
    </HoldingsFrame>
  );
}

/** Trade: the page's one primary action, in the Holdings header and the empty state. ⇅, not
 *  ⇄, which means a transfer in Expenses. */
export function TradeButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      icon={<ArrowDownUp aria-hidden="true" className="h-4 w-4" />}
      onClick={onClick}
    >
      {t("investments.holdings.trade")}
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
