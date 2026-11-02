import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Lock, Trash2 } from "lucide-react";
import { useAccounts, type Account } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney, formatUnits } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FieldError } from "@/shared/ui/field";
import { IconButton } from "@/shared/ui/IconButton";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import {
  useDeleteEntry,
  useEntries,
  useRestoreEntry,
  type DeletedEntry,
  type Entry,
  type Line,
} from "./api";
import { LineSubtitle, usePlainFigures } from "./holdingParts";
import { useOwner } from "./owner";
import { formatPrice, shortDay } from "./units";

/** "23 Oct 2026", for a calendar day: in UTC, so it never slips a day. */
function longDay(day: string, vocab: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/** Units an entry moved, as a sentence says them: unsigned, but an edit keeps its sign. */
const moved = (e: { type: Entry["type"]; units: string }, locale: string) =>
  formatUnits(
    e.type === "adjust" ? e.units : e.units.replace(/^-/, ""),
    locale,
    {
      signDisplay: e.type === "adjust" ? "exceptZero" : "auto",
    },
  );

let deletes = 0;

/**
 * History (UX review §2.6): the line's entries, newest first, each deletable with no
 * confirm, as Undo in the toast brings it back with its cash. A delete the ledger refuses
 * says why under its row. Entries in an archived account are read-only.
 */
export function HistoryDialog({
  line,
  onClose,
}: {
  line: Line;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const { instrument } = line;
  // A child's page lists, deletes and restores that child's entries only.
  const owner = useOwner();
  const entries = useEntries(instrument.id, owner?.id);
  const open = useAccounts().data;
  const remove = useDeleteEntry(owner?.id);
  const restore = useRestoreEntry(owner?.id);
  const qc = useQueryClient();
  const toast = useToast();
  const plain = usePlainFigures();
  const closeRef = useRef<HTMLButtonElement>(null);
  const deleteRefs = useRef(new Map<string, HTMLButtonElement>());
  const [refused, setRefused] = useState<Record<string, string>>({});
  // A second press on a row whose DELETE is still in flight does nothing.
  // A ref, not state: two presses inside one render must both see the first.
  const deleting = useRef(new Set<string>());
  // Where focus goes once a deleted row has gone: the next row's Delete, else the one
  // before, else (nothing left) Close.
  const [focusAfter, setFocusAfter] = useState<{
    gone: string;
    next: string[];
  }>();
  const list = entries.data;

  useEffect(() => {
    if (!focusAfter || !list || list.some((e) => e.id === focusAfter.gone))
      return;
    const target = focusAfter.next
      .map((id) => deleteRefs.current.get(id))
      .find((el) => el?.isConnected);
    (target ?? closeRef.current)?.focus();
    setFocusAfter(undefined);
  }, [focusAfter, list]);

  const archived = (accountId: string) =>
    !!open && !open.some((a) => a.id === accountId);

  const what = (e: { type: Entry["type"]; units: string }) =>
    t(`investments.history.what.${e.type}`, { units: moved(e, locale) });

  async function deleteEntry(entry: Entry, index: number) {
    if (deleting.current.has(entry.id)) return;
    deleting.current.add(entry.id);
    setRefused((x) => ({ ...x, [entry.id]: "" }));
    const rows = list ?? [];
    try {
      const deleted = await remove.mutateAsync(entry.id);
      // What another row was refused for rested on this one: it may be allowed now.
      setRefused({});
      setFocusAfter({
        gone: entry.id,
        next: [rows[index + 1], rows[index - 1]]
          .filter((e): e is Entry => !!e)
          .map((e) => e.id),
      });
      toastDeleted(deleted, entry.account_name);
    } catch (err) {
      setRefused((x) => ({ ...x, [entry.id]: errorMessage(err, t) }));
    } finally {
      deleting.current.delete(entry.id);
    }
  }

  function toastDeleted(deleted: DeletedEntry, accountName: string) {
    // The balance once the cash went back, as the refreshed accounts say it.
    const account = deleted.cash_amount
      ? qc
          .getQueryData<Account[]>(["accounts"])
          ?.find((a) => a.id === deleted.account_id)
      : undefined;
    const message = [
      t("investments.history.deleted", {
        what: t(`investments.history.what.${deleted.type}`, {
          units: plain.units(
            deleted.type === "adjust"
              ? deleted.units
              : deleted.units.replace(/^-/, ""),
            { signed: deleted.type === "adjust" },
          ),
        }),
        symbol: instrument.symbol,
        date: shortDay(deleted.day, vocab),
      }),
      account?.balance
        ? t("investments.history.cashBack", {
            account: accountName,
            amount: plain.money(account.balance.amount, account.currency),
          })
        : null,
    ]
      .filter(Boolean)
      .join(" ");
    toast.push({
      kind: "success",
      message,
      dedupeKey: `investments-deleted-${deleted.id}-${++deletes}`,
      action: {
        label: t("common.undo"),
        // A mutation's own refresh still runs once the dialog has closed.
        onClick: () =>
          void restore
            .mutateAsync(deleted)
            .catch((e: unknown) =>
              toast.push({ kind: "error", message: errorMessage(e, t) }),
            ),
      },
    });
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      title={
        owner
          ? t("investments.dialog.titleFor", {
              title: t("investments.dialog.title.history", {
                symbol: instrument.symbol,
              }),
              name: owner.name,
            })
          : t("investments.dialog.title.history", {
              symbol: instrument.symbol,
            })
      }
    >
      <LineSubtitle line={line} show="name" />
      {entries.isError ? (
        <Alert tone="danger" role="alert">
          {errorMessage(entries.error, t)}
        </Alert>
      ) : !list ? (
        <div aria-busy="true" className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          variant="inline"
          titleAs="h3"
          title={t("investments.history.emptyTitle")}
          body={t("investments.history.emptyBody")}
        />
      ) : (
        <ul className="-mx-1 max-h-[60vh] divide-y divide-border overflow-y-auto px-1 [scrollbar-gutter:stable]">
          {list.map((entry, i) => {
            const cash = entry.cash_amount;
            const readOnly = archived(entry.account_id);
            const priced = entry.price
              ? formatPrice(entry.price, instrument.currency, locale)
              : null;
            const key =
              entry.type === "buy" || entry.type === "sell"
                ? `investments.history.${entry.type === "buy" ? "bought" : "sold"}${priced ? "At" : ""}`
                : `investments.history.${entry.type}`;
            return (
              <li
                key={entry.id}
                className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-4 py-3"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-sm text-text">
                    <Trans
                      i18nKey={key}
                      values={{ units: moved(entry, locale), price: priced }}
                      components={{ units: <Sensitive /> }}
                    />
                    {entry.fees && sign(entry.fees) > 0 && (
                      <>
                        {" · "}
                        <Trans
                          i18nKey="investments.history.fees"
                          values={{
                            fees: formatMoney(
                              entry.fees,
                              instrument.currency,
                              locale,
                            ),
                          }}
                          components={{ m: <Sensitive /> }}
                        />
                      </>
                    )}
                  </p>
                  <p className="text-xs text-text-muted">
                    {[
                      longDay(entry.day, vocab),
                      entry.account_name,
                      entry.source === "manual"
                        ? null
                        : t(`investments.history.source.${entry.source}`),
                      entry.note,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div className="whitespace-nowrap pt-px text-right text-sm tabular-nums">
                  {cash && entry.cash_currency ? (
                    <span
                      className={sign(cash) > 0 ? "text-success" : "text-text"}
                    >
                      <Sensitive>
                        {formatMoney(cash, entry.cash_currency, locale, {
                          signDisplay: "exceptZero",
                        })}
                      </Sensitive>
                    </span>
                  ) : (
                    <span className="sr-only">
                      {t("investments.history.noCash")}
                    </span>
                  )}
                </div>
                <div className="flex justify-end">
                  {entry.source === "kraken" ? (
                    // Kraken's units change only at Kraken (Ruling 94): nothing to delete
                    // here. The icon keeps the delete button's place.
                    <span
                      role="img"
                      aria-label={t("investments.history.krakenOnly")}
                      title={t("investments.history.krakenOnly")}
                      className="flex h-8 w-8 items-center justify-center text-text-muted"
                    >
                      <Lock aria-hidden="true" className="h-4 w-4" />
                    </span>
                  ) : readOnly ? (
                    <span className="pt-px text-xs text-text-muted">
                      {t("investments.history.archived")}
                    </span>
                  ) : (
                    <IconButton
                      ref={(el) => {
                        if (el) deleteRefs.current.set(entry.id, el);
                        else deleteRefs.current.delete(entry.id);
                      }}
                      size="sm"
                      label={t("investments.history.delete", {
                        what: what(entry),
                        date: shortDay(entry.day, vocab),
                        account: entry.account_name,
                      })}
                      icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                      onClick={() => void deleteEntry(entry, i)}
                    />
                  )}
                </div>
                {refused[entry.id] && (
                  <div className="col-span-full mt-2">
                    <FieldError>{refused[entry.id]}</FieldError>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex justify-end">
        <Button ref={closeRef} variant="secondary" onClick={onClose}>
          {t("common.close")}
        </Button>
      </div>
    </Dialog>
  );
}
