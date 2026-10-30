import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAllTrades, type Line, type Overview } from "./api";
import { HistoryDialog } from "./HistoryDialog";
import { useOwner } from "./owner";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Skeleton } from "@/shared/ui/Skeleton";
import { TradeRow } from "./TradeRow";

/**
 * "See all history" (UX review children-row §2.2): every buy and sale of the owner (the
 * household's own on its page, a child's on theirs), newest first, 50 at a time. Read-only: a ticker still in the overview opens that holding's own
 * History (which deletes, with Undo) over this one; a holding long gone is plain text.
 */
export function AllHistoryDialog({
  overview,
  onClose,
}: {
  overview: Overview;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const owner = useOwner();
  const trades = useAllTrades(owner?.id);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [line, setLine] = useState<Line | null>(null);
  // The ticker that opened a holding's History gets focus back when it closes.
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!line) opener.current?.focus();
  }, [line]);
  const lines = useMemo(
    () =>
      new Map(
        overview.groups
          .flatMap((g) => g.lines)
          .map((l) => [l.instrument.id, l] as const),
      ),
    [overview],
  );
  const items = trades.data?.pages.flatMap((p) => p.items);

  return (
    <>
      <Dialog
        open
        size="md"
        onClose={onClose}
        initialFocus={closeRef}
        title={
          owner
            ? t("investments.recent.allTitle", { name: owner.name })
            : t("investments.recent.allTitleHousehold")
        }
      >
        {trades.isError && !items ? (
          <Alert
            tone="danger"
            role="alert"
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void trades.refetch()}
              >
                {t("common.retry")}
              </Button>
            }
          >
            {t("investments.recent.loadError")}
          </Alert>
        ) : !items ? (
          <div aria-busy="true" className="flex flex-col gap-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-text-muted">
            {t(
              owner
                ? "investments.recent.empty"
                : "investments.recent.emptyHousehold",
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="-mx-1 max-h-[60vh] overflow-y-auto px-1 [container-type:inline-size] [scrollbar-gutter:stable]">
              <ul className="divide-y divide-border">
                {items.map((entry) => {
                  const held = lines.get(entry.instrument.id);
                  return (
                    <TradeRow
                      key={entry.id}
                      entry={entry}
                      onOpen={
                        held
                          ? (el) => {
                              opener.current = el;
                              setLine(held);
                            }
                          : undefined
                      }
                    />
                  );
                })}
              </ul>
            </div>
            {trades.hasNextPage && (
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={trades.isFetchingNextPage}
                  onClick={() => void trades.fetchNextPage()}
                >
                  {t("investments.recent.showMore")}
                </Button>
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end">
          <Button ref={closeRef} variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      </Dialog>
      {/* Beside, not inside, this dialog: a nested dialog's close would bubble up and close
          this one too. */}
      {line && <HistoryDialog line={line} onClose={() => setLine(null)} />}
    </>
  );
}
