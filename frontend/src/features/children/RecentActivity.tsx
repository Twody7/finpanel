import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { useRecentEntries, type Overview } from "@/features/investments/api";
import { useOwner } from "@/features/investments/owner";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Skeleton } from "@/shared/ui/Skeleton";
import { AllHistoryDialog } from "./AllHistoryDialog";
import { TradeRow } from "./TradeRow";

/** How many buys and sales the card lists; past that, "See all history". */
const RECENT = 4;

const SECTION = `${CARD} ${CARD_PADDING} flex flex-1 flex-col gap-2 [container-type:inline-size]`;

/**
 * "Recent activity" (UX review children-row §2.2): the child's last four buys and sales, as
 * a log. "See all history" shows only when there are more than the card lists. Every save,
 * delete, undo and restore refreshes it (its query sits under the entries' key).
 */
export function RecentActivity({ overview }: { overview: Overview }) {
  const { t } = useTranslation();
  const titleId = useId();
  const owner = useOwner();
  const recent = useRecentEntries(owner?.id, RECENT);
  const [all, setAll] = useState(false);
  const seeAll = useRef<HTMLButtonElement>(null);
  // Closing the dialog puts focus back on the button that opened it.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !all) seeAll.current?.focus();
    wasOpen.current = all;
  }, [all]);
  const data = recent.data;

  let body;
  if (!data && recent.isError)
    // One line, not an Alert box: a box inside a card is nesting.
    body = (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm text-danger">{t("children.recent.error")}</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void recent.refetch()}
        >
          {t("common.retry")}
        </Button>
      </div>
    );
  else if (!data) body = <RecentRowsSkeleton />;
  else if (data.items.length === 0)
    body = (
      <p className="text-sm text-text-muted">{t("children.recent.empty")}</p>
    );
  else
    body = (
      <>
        <ul className="divide-y divide-border">
          {data.items.map((entry) => (
            <TradeRow key={entry.id} entry={entry} />
          ))}
        </ul>
        {data.next !== null && (
          <div className="mt-auto pt-3">
            <Button
              ref={seeAll}
              variant="secondary"
              size="sm"
              onClick={() => setAll(true)}
            >
              {t("children.recent.seeAll")}
              <ChevronRight aria-hidden="true" className="-mr-1 h-4 w-4" />
            </Button>
          </div>
        )}
      </>
    );

  return (
    <>
      <section aria-labelledby={titleId} className={SECTION}>
        <SectionHeader titleId={titleId} title={t("children.recent.title")} />
        {body}
      </section>
      {all && (
        <AllHistoryDialog overview={overview} onClose={() => setAll(false)} />
      )}
    </>
  );
}

function RecentRowsSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-1 flex-col gap-2">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-9" />
      ))}
      <Skeleton className="mt-auto h-5 w-28" />
    </div>
  );
}

/** The card's outline while the overview loads. */
export function RecentActivitySkeleton() {
  return (
    <div
      aria-hidden="true"
      className={`${CARD} ${CARD_PADDING} flex flex-1 flex-col gap-3`}
    >
      <Skeleton className="h-5 w-32" />
      <RecentRowsSkeleton />
    </div>
  );
}
