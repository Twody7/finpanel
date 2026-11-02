import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Skeleton } from "@/shared/ui/Skeleton";
import { AllHistoryDialog } from "./AllHistoryDialog";
import { useRecentEntries, type Overview } from "./api";
import { useOwner } from "./owner";
import { rowsThatFit } from "./railFit";
import { TradeRow } from "./TradeRow";

/** The fewest buys and sales the card lists; past what it shows, "See all history". */
const RECENT = 4;

const SECTION = `${CARD} ${CARD_PADDING} flex h-full flex-col gap-2 [container-type:inline-size]`;

/**
 * "Recent activity" (UX review children-row §2.2): the owner's last buys and sales, as a log
 * (the household's own on its page, a child's on theirs). Four rows; with `space` (the px the
 * card may take on the household's page, beside its holdings or its split), as many whole
 * rows as fit there, of the `limit` fetched, never under four. "See all history" shows whenever there are more
 * than it lists. With `named`, a wide card names each holding after its ticker. Every save,
 * delete, undo and restore refreshes it (its query sits under the entries' key).
 */
export function RecentActivity({
  overview,
  limit = RECENT,
  space,
  give,
  named = false,
}: {
  overview: Overview;
  limit?: number;
  space?: number;
  /** What the last row may run past `space` by (`rowsThatFit`). */
  give?: number;
  named?: boolean;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const owner = useOwner();
  const recent = useRecentEntries(owner?.id, limit);
  const [all, setAll] = useState(false);
  const seeAll = useRef<HTMLButtonElement>(null);
  // Closing the dialog puts focus back on the button that opened it.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !all) seeAll.current?.focus();
    wasOpen.current = all;
  }, [all]);
  const data = recent.data;
  const items = data?.items ?? [];

  // How many rows fit in `space`: the card's height less its list's is its own header,
  // padding and footer; a row is the list's rows' height over their count. Neither depends
  // on how many rows show, so this settles in one pass (no layout loop). Measured again
  // whenever the space, the entries (and with them See all history) or the rows shown change,
  // and whenever the card resizes: a row is two lines under 24rem of its width, one above, so
  // a width change alone can change how many fit.
  const [shown, setShown] = useState(RECENT);
  const card = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const count = items.length;
  const measure = useCallback(() => {
    const rows = list.current?.children;
    if (!card.current || !list.current || !rows?.length) return;
    const top = rows[0]!.getBoundingClientRect().top;
    const bottom = rows[rows.length - 1]!.getBoundingClientRect().bottom;
    const next = rowsThatFit({
      space,
      chrome:
        card.current.getBoundingClientRect().height -
        list.current.getBoundingClientRect().height,
      row: (bottom - top) / rows.length,
      min: RECENT,
      max: count,
      give,
    });
    setShown((was) => (was === next ? was : next));
  }, [space, count, give]);
  useLayoutEffect(measure, [measure, data, shown]);
  useEffect(() => {
    const el = card.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  const hidden = shown < items.length;
  const more = !!data && (data.next !== null || hidden);

  let body;
  if (!data && recent.isError)
    // One line, not an Alert box: a box inside a card is nesting.
    body = (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm text-danger">{t("investments.recent.error")}</p>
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
  else if (items.length === 0)
    body = (
      <p className="text-sm text-text-muted">
        {t(
          owner
            ? "investments.recent.empty"
            : "investments.recent.emptyHousehold",
        )}
      </p>
    );
  else
    body = (
      <>
        {/* `flex-1`: room the card has beyond its last whole row stays inside the list, so
            the card's height less the list's is always its own chrome. */}
        <ul ref={list} className="flex-1 divide-y divide-border">
          {items.slice(0, shown).map((entry) => (
            <TradeRow key={entry.id} entry={entry} named={named} />
          ))}
        </ul>
        {more && (
          <div className="mt-auto pt-3">
            <Button
              ref={seeAll}
              variant="secondary"
              size="sm"
              onClick={() => setAll(true)}
            >
              {t("investments.recent.seeAll")}
              <ChevronRight aria-hidden="true" className="-mr-1 h-4 w-4" />
            </Button>
          </div>
        )}
      </>
    );

  return (
    <>
      <section
        ref={card}
        aria-labelledby={titleId}
        className={SECTION}
        // Rows held back for want of room: the card still reaches the end of `space`, its
        // last part of a row left above See all history.
        style={space !== undefined && hidden ? { minHeight: space } : undefined}
      >
        <SectionHeader
          titleId={titleId}
          title={t("investments.recent.title")}
        />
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
      className={`${CARD} ${CARD_PADDING} flex h-full flex-col gap-3`}
    >
      <Skeleton className="h-5 w-32" />
      <RecentRowsSkeleton />
    </div>
  );
}
