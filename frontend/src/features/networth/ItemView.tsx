import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { negate } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { DetailList } from "@/shared/ui/DetailList";
import { InfoTip } from "@/shared/ui/InfoTip";
import { RowViewDialog } from "@/shared/ui/RowViewDialog";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useValues, type Item } from "./api";
import { ItemDialog } from "./ItemDialog";
import { fullDay } from "./items";

/** Past this many values the list scrolls in its own box. */
const SHOWN = 6;
/** One value's line: a fixed height, so the box below can end half way down the next. */
const LINE = "flex h-9 items-center justify-between gap-4 px-1";
// Six 36px lines, five 1px dividers, and half of the seventh line: it ends mid-line, so more
// shows.
const BOX = "max-h-[15rem] overflow-y-auto";

/** "10 November 2026", for a calendar day, in UTC so it never slips a day. */
const longDay = (day: string, vocab: string) =>
  new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));

type Props = {
  item: Item;
  /** The figures left it out for want of an exchange rate. */
  leftOut: boolean;
  onClose: () => void;
  /** Gives focus back to the item's line once the view has closed. */
  returnFocus: () => void;
  /** The item as its edit saved it, shown until the list has read it again. */
  onSaved: (item: Item) => void;
};

/**
 * An asset's or a debt's view (row view dialog, spec §3.2): its kind and side, its value, when
 * it was valued and tracked from, and its dated values, read-only (they are corrected in ⋯
 * Value history). Its pencil edits the item's kind, name and liquid switch in place.
 */
export function ItemView({
  item,
  leftOut,
  onClose,
  returnFocus,
  onSaved,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const owned = item.side === "owned";
  // A debt reads as money out, as on its line.
  const amount = owned ? item.value : negate(item.value);

  return (
    <RowViewDialog
      title={item.name}
      subtitle={
        <span className="flex flex-wrap items-center gap-2">
          <span>
            {`${t(`networth.kind.${item.kind}`)} · ${t(
              owned ? "networth.form.owned" : "networth.form.owed",
            )}`}
          </span>
          {item.liquid && <Badge>{t("networth.items.liquid")}</Badge>}
        </span>
      }
      lead={
        <span className="flex items-center gap-2">
          <Sensitive>{formatMoney(amount, item.currency, locale)}</Sensitive>
          {leftOut && (
            <InfoTip
              tone="warning"
              label={t("networth.leftOut.tail")}
              tip={t("networth.leftOut.item")}
            />
          )}
        </span>
      }
      onClose={onClose}
      returnFocus={returnFocus}
      editLabel={t("networth.form.editTitle", { name: item.name })}
      renderEditor={(back) => (
        <ItemDialog item={item} onClose={back} onSaved={onSaved} />
      )}
    >
      <DetailList
        items={[
          {
            label: t("networth.view.lastValued"),
            value: longDay(item.value_day, vocab),
          },
          {
            label: t("networth.view.since"),
            value: longDay(item.since, vocab),
          },
          { label: t("networth.view.currency"), value: item.currency },
          {
            label: t("networth.form.liquid"),
            value:
              owned &&
              t(item.liquid ? "networth.view.yes" : "networth.view.no"),
          },
        ]}
      />
      <Values item={item} />
    </RowViewDialog>
  );
}

/** The item's dated values, newest first, as Value history lists them, without its edits. */
function Values({ item }: { item: Item }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const values = useValues(item.id);
  const headingId = useId();
  const list = [...(values.data ?? [])].sort((a, b) =>
    a.day < b.day ? 1 : a.day > b.day ? -1 : 0,
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium text-text">
        {t("networth.view.values")}
      </h3>
      {values.isPending ? (
        <div
          aria-busy="true"
          className="divide-y divide-border border-y border-border"
        >
          {[0, 1, 2].map((i) => (
            <div key={i} aria-hidden="true" className={LINE}>
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 w-20" />
            </div>
          ))}
        </div>
      ) : values.isError ? (
        <div className="flex flex-col items-start gap-3">
          <Alert tone="danger" role="alert">
            {t("networth.view.valuesError", {
              error: errorMessage(values.error, t),
            })}
          </Alert>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void values.refetch()}
          >
            {t("networth.items.retry")}
          </Button>
        </div>
      ) : (
        <ul
          aria-labelledby={headingId}
          // Scrolled by the keyboard too, once there is more than it shows.
          tabIndex={list.length > SHOWN ? 0 : undefined}
          className={`${BOX} divide-y divide-border border-y border-border`}
        >
          {list.map((v, i) => (
            <li key={v.id} className={LINE}>
              <span className="flex min-w-0 items-center gap-2 text-sm text-text">
                <span>{fullDay(v.day, vocab)}</span>
                {i === list.length - 1 && (
                  <Badge>{t("networth.values.start")}</Badge>
                )}
              </span>
              <span className="whitespace-nowrap text-right text-sm tabular-nums text-text">
                <Sensitive>
                  {formatMoney(v.amount, item.currency, locale)}
                </Sensitive>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
