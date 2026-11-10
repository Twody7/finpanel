import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Pencil, Plus, Trash2 } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { negate } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { ActionMenu } from "@/shared/ui/ActionMenu";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { InfoTip } from "@/shared/ui/InfoTip";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import { useDeleteItem, useItems, type Item, type LeftOut } from "./api";
import { ItemDialog } from "./ItemDialog";
import {
  isLeftOut,
  SIDES,
  sideItems,
  today,
  updatedDay,
  useFlash,
} from "./items";
import { ValueDialog } from "./ValueDialog";
import { ValuesDialog } from "./ValuesDialog";

/** The heading focus lands on once a line has gone (deleted): a fixed id, as the card may
 *  have remounted by then (the page's layout changes with the first or last thing counted). */
const HEADING_ID = "networth-items-heading";

// The card body is the container: from 44rem of its own width the lines take the list's
// columns (Name, Kind, Updated, Value, actions), every group and line a subgrid of it so the
// columns line up across both groups. Narrower, a line stacks: its name, with kind and day
// under it, on the left, its value on the right; the buttons on a line of their own on a
// phone, from 36rem under the value.
const WIDE_GRID =
  "[@container(min-width:44rem)]:grid [@container(min-width:44rem)]:grid-cols-[minmax(12rem,1fr)_repeat(3,auto)_auto] [@container(min-width:44rem)]:gap-x-6";
const SUBGRID =
  "[@container(min-width:44rem)]:col-span-full [@container(min-width:44rem)]:grid [@container(min-width:44rem)]:grid-cols-subgrid [@container(min-width:44rem)]:gap-x-6";
const ROW = `grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 border-t border-border px-4 py-2.5 transition-colors hover:bg-surface-subtle/40 sm:px-5 [grid-template-areas:'id_value'_'actions_actions'] [@container(min-width:36rem)]:[grid-template-areas:'id_value'_'id_actions'] ${SUBGRID} [@container(min-width:44rem)]:items-center [@container(min-width:44rem)]:[grid-template-areas:none]`;
/** A cell placed by area while stacked, by column from 44rem. */
const AT_WIDE = "[@container(min-width:44rem)]:[grid-area:auto]";
/** Kind and Updated: their own columns from 44rem; the name's sub-line says them before. */
const WIDE_ONLY = "hidden [@container(min-width:44rem)]:block";
/** The update button and ⋯ always in the same two slots, so ⋯ never moves. */
const ACTIONS =
  "mt-1.5 grid grid-cols-[minmax(7.5rem,auto)_2rem] justify-end gap-2 [@container(min-width:36rem)]:self-end [@container(min-width:44rem)]:mt-0 [@container(min-width:44rem)]:self-auto";

type Open =
  | { kind: "add" }
  | { kind: "edit" | "value" | "values" | "delete"; item: Item }
  | null;

/**
 * Things the household owns and owes that no bank or broker tracks, in two groups, "You own"
 * then "You owe", each by kind then name. A line shows its value in its own currency (a
 * debt's negative) and when it was last valued, with Update value (or amount) and a menu for
 * Edit, History of values and Delete.
 */
export function ItemsCard({
  leftOut,
  className = "",
}: {
  /** What the figures left out for want of an exchange rate: those lines say so. */
  leftOut: LeftOut[];
  className?: string;
}) {
  const { t } = useTranslation();
  const items = useItems();
  const toast = useToast();
  const remove = useDeleteItem();
  const [open, setOpen] = useState<Open>(null);
  // The dialogs are unmounted, not closed, so the browser gives no focus back: it returns
  // to what opened them (the menu hands focus to its ⋯ before it acts).
  const opener = useRef<HTMLElement | null>(null);

  function show(next: NonNullable<Open>) {
    opener.current = document.activeElement as HTMLElement | null;
    if (next.kind === "delete") remove.reset();
    setOpen(next);
  }
  function close() {
    setOpen(null);
    // A tick later: the line may re-render (or be gone) first.
    setTimeout(() => {
      const back = opener.current;
      if (back?.isConnected) back.focus();
      else document.getElementById(HEADING_ID)?.focus();
    }, 0);
  }
  async function confirmDelete(item: Item) {
    try {
      await remove.mutateAsync(item.id);
      toast.push({
        kind: "success",
        message: t("networth.items.deleted", { name: item.name }),
      });
      opener.current = null;
      close();
    } catch {
      // Said in the confirmation, from the mutation's error.
    }
  }
  // The newest copy of the item a dialog is about, once the list has refreshed.
  const current = (item: Item) =>
    items.data?.find((i) => i.id === item.id) ?? item;

  return (
    <section
      aria-labelledby={HEADING_ID}
      className={`${CARD} min-w-0 overflow-hidden ${className}`}
    >
      <SectionHeader
        className="p-4 sm:p-5"
        titleId={HEADING_ID}
        headingTabIndex={-1}
        title={t("networth.items.title")}
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => show({ kind: "add" })}
          >
            {t("networth.items.add")}
          </Button>
        }
      />
      <div className="[container-type:inline-size]">
        {items.isPending ? (
          <ItemsSkeleton />
        ) : items.isError ? (
          <div className="flex flex-col items-start gap-3 px-4 pb-4 sm:px-5 sm:pb-5">
            <Alert tone="danger" role="alert">
              {t("networth.items.loadError", {
                error: errorMessage(items.error, t),
              })}
            </Alert>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void items.refetch()}
            >
              {t("networth.items.retry")}
            </Button>
          </div>
        ) : items.data.length === 0 ? (
          <EmptyState
            variant="inline"
            titleAs="h3"
            title={t("networth.items.emptyTitle")}
            body={t("networth.items.emptyBody")}
          />
        ) : (
          <ItemsList
            items={items.data}
            leftOut={leftOut}
            onOpen={(kind, item) => show({ kind, item })}
          />
        )}
      </div>

      {open?.kind === "add" && <ItemDialog onClose={close} />}
      {open?.kind === "edit" && (
        <ItemDialog item={current(open.item)} onClose={close} />
      )}
      {open?.kind === "value" && (
        <ValueDialog item={current(open.item)} onClose={close} />
      )}
      {open?.kind === "values" && (
        <ValuesDialog item={current(open.item)} onClose={close} />
      )}
      {open?.kind === "delete" && (
        <ConfirmDialog
          open
          title={t("networth.delete.title", { name: open.item.name })}
          body={t("networth.delete.body")}
          confirmLabel={t("networth.delete.confirm")}
          loading={remove.isPending}
          error={remove.isError ? errorMessage(remove.error, t) : null}
          onConfirm={() => void confirmDelete(open.item)}
          onCancel={close}
        />
      )}
    </section>
  );
}

type LineAction = "edit" | "value" | "values" | "delete";

function ItemsList({
  items,
  leftOut,
  onOpen,
}: {
  items: Item[];
  leftOut: LeftOut[];
  onOpen: (action: LineAction, item: Item) => void;
}) {
  const { t, i18n } = useTranslation();
  const vocab = displayLocale(i18n.language, useLocale());
  return (
    <div className={WIDE_GRID}>
      {/* The column names, shown from 44rem. Each line's cells say what they are by their
          sub-line and place, so the row is for the eye only. */}
      <div
        aria-hidden="true"
        className={`hidden px-4 pb-2 text-xs font-medium text-text-muted sm:px-5 ${SUBGRID}`}
      >
        <span>{t("networth.items.col.name")}</span>
        <span>{t("networth.items.col.kind")}</span>
        <span>{t("networth.items.col.updated")}</span>
        <span className="text-right">{t("networth.items.col.value")}</span>
        <span className="sr-only">{t("networth.items.col.actions")}</span>
      </div>
      {SIDES.map((side) => {
        const lines = sideItems(items, side, vocab);
        if (lines.length === 0) return null;
        return (
          <div key={side} data-group="" className={SUBGRID}>
            <h3
              className={`border-t border-border bg-surface-subtle/60 px-4 py-2 text-sm font-semibold text-text sm:px-5 [@container(min-width:44rem)]:col-span-full`}
            >
              {t(
                side === "owned"
                  ? "networth.items.groupOwned"
                  : "networth.items.groupOwed",
              )}
            </h3>
            <ul className={SUBGRID}>
              {lines.map((item) => (
                <ItemLine
                  key={item.id}
                  item={item}
                  leftOut={isLeftOut(item, leftOut)}
                  onOpen={onOpen}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function ItemLine({
  item,
  leftOut,
  onOpen,
}: {
  item: Item;
  leftOut: boolean;
  onOpen: (action: LineAction, item: Item) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const [menuOpen, setMenuOpen] = useState(false);
  const owned = item.side === "owned";
  const kind = t(`networth.kind.${item.kind}`);
  const updated = updatedDay(item.value_day, vocab, today());
  // A debt reads as money out wherever it isn't its own history: negative, body colour.
  const amount = owned ? item.value : negate(item.value);
  const flash = useFlash(item.value);
  const name = item.name;
  return (
    <li className={ROW}>
      <div
        className={`flex min-w-0 flex-col gap-0.5 [grid-area:id] ${AT_WIDE}`}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            data-name=""
            className="min-w-0 break-words text-sm font-medium text-text"
          >
            {name}
          </span>
          {item.liquid && <Badge>{t("networth.items.liquid")}</Badge>}
        </span>
        <span className="text-xs text-text-muted [@container(min-width:44rem)]:hidden">
          {`${kind} · ${updated}`}
        </span>
      </div>
      <span className={`${WIDE_ONLY} text-sm text-text-muted`}>{kind}</span>
      <span
        className={`${WIDE_ONLY} whitespace-nowrap text-sm text-text-muted`}
      >
        {updated}
      </span>
      <span
        className={`flex items-center justify-end gap-1 justify-self-end whitespace-nowrap text-right [grid-area:value] ${AT_WIDE}`}
      >
        <span
          key={flash.key}
          className={`rounded-sm text-sm font-semibold tabular-nums text-text ${flash.className}`}
        >
          <Sensitive>{formatMoney(amount, item.currency, locale)}</Sensitive>
        </span>
        {leftOut && (
          <InfoTip
            tone="warning"
            label={t("networth.leftOut.tail")}
            tip={t("networth.leftOut.item")}
          />
        )}
      </span>
      <div className={`[grid-area:actions] ${AT_WIDE}`}>
        <div className={ACTIONS}>
          <Button
            variant="secondary"
            size="sm"
            className="w-full"
            aria-label={t(
              owned
                ? "networth.items.updateValueOf"
                : "networth.items.updateAmountOf",
              { name },
            )}
            onClick={() => onOpen("value", item)}
          >
            {t(
              owned
                ? "networth.items.updateValue"
                : "networth.items.updateAmount",
            )}
          </Button>
          <ActionMenu
            label={t("networth.items.more", { name })}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            items={[
              {
                label: t("networth.items.edit"),
                icon: <Pencil aria-hidden="true" className="h-4 w-4" />,
                onSelect: () => onOpen("edit", item),
              },
              {
                label: t("networth.items.history"),
                icon: <History aria-hidden="true" className="h-4 w-4" />,
                onSelect: () => onOpen("values", item),
              },
              {
                label: t("networth.items.delete"),
                icon: <Trash2 aria-hidden="true" className="h-4 w-4" />,
                danger: true,
                separatorBefore: true,
                onSelect: () => onOpen("delete", item),
              },
            ]}
          />
        </div>
      </div>
    </li>
  );
}

/** Three lines' outline while the list loads: a name, a value and a button-sized block. */
function ItemsSkeleton() {
  return (
    <div aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          aria-hidden="true"
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-t border-border px-4 py-3 sm:px-5"
        >
          <Skeleton className="h-4 w-40" />
          <span className="flex items-center gap-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-28" />
          </span>
        </div>
      ))}
    </div>
  );
}
