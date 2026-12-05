import { useTranslation } from "react-i18next";
import { Link2 } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { CopyValue } from "@/shared/ui/CopyValue";
import { DetailList } from "@/shared/ui/DetailList";
import { RowViewDialog } from "@/shared/ui/RowViewDialog";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { Line } from "./api";
import { EditUnitsDialog } from "./EditUnitsDialog";
import { compareUnits } from "./entryForm";
import { NextTry, Upcoming, useLinePrice, useLineRights } from "./HoldingGroup";
import { LineSubtitle } from "./holdingParts";
import { useOwner } from "./owner";
import { lineUnits } from "./units";

/** A lead that is a word, not a figure: muted, at the body's size. */
const WORD = "flex flex-col text-base font-normal text-text-muted";

type Props = {
  line: Line;
  /** The base currency the worth is in. */
  currency: string;
  isArchived: (accountId: string) => boolean;
  isExchange: (accountId: string) => boolean;
  onClose: () => void;
  /** Gives focus back to the line's opener once the view has closed. */
  returnFocus: () => void;
};

/**
 * A holding's view (row view dialog, spec §4.2): what it is worth, its units, its price and
 * the day's move, its kind and ISIN, and the accounts it is held in. Its pencil is the line's
 * Edit units, in place (the household's page with children: a figure per owner); a line held
 * only at Kraken says its units change only there.
 */
export function HoldingView({
  line,
  currency,
  isArchived,
  isExchange,
  onClose,
  returnFocus,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const owner = useOwner();
  const now = new Date();
  const { instrument, price } = line;
  const soldOut = line.sold_out;
  const { fromKraken, unknownAsset, canEdit } = useLineRights(
    line,
    isArchived,
    isExchange,
  );
  const { priceText, priceFrom, staleBadge, dayMove, dayTone, daySaid } =
    useLinePrice(line, now);
  // As the editors' titles: "GIX", and on a child's page "GIX · Mira".
  const title = owner
    ? t("investments.dialog.titleFor", {
        title: instrument.symbol,
        name: owner.name,
      })
    : instrument.symbol;
  const notYet = compareUnits(line.units, "0") === 0 && !!line.upcoming;
  const noRate = line.value === null && price !== null && !soldOut;

  const lead = notYet ? (
    <span className={WORD}>{t("investments.line.notHeldYet")}</span>
  ) : line.value !== null ? (
    <span className={soldOut ? "text-text-muted" : undefined}>
      <Sensitive>{formatMoney(line.value, currency, locale)}</Sensitive>
    </span>
  ) : (
    <span className={WORD}>
      {t("investments.line.notCounted")}
      {noRate && (
        <span className="text-sm">
          {t("investments.line.noRate", { currency: price.currency })}
        </span>
      )}
    </span>
  );

  const units = (
    <>
      <span className="tabular-nums">
        <Sensitive>{lineUnits(line.units, instrument.kind, locale)}</Sensitive>
      </span>
      {line.upcoming && (
        <span className="block text-xs text-text-muted">
          <Upcoming line={line} />
        </span>
      )}
    </>
  );

  const priceValue = priceText ? (
    <span className="flex flex-col items-start gap-1">
      <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap tabular-nums">
        <span>{priceText}</span>
        {dayMove && (
          <>
            <span
              aria-hidden="true"
              className={`text-xs font-medium ${dayTone}`}
            >
              {dayMove}
            </span>
            <span className="sr-only">{daySaid}</span>
          </>
        )}
      </span>
      <span className="text-xs text-text-muted">{priceFrom}</span>
      {staleBadge}
    </span>
  ) : soldOut ? (
    <span className="text-text-muted">{t("investments.line.noPrice")}</span>
  ) : unknownAsset ? (
    t("investments.line.noPriceSource", { symbol: instrument.symbol })
  ) : (
    <NextTry line={line} now={now} vocab={vocab} locale={locale} />
  );

  const heldIn = line.accounts.length > 0 && (
    <ul className="flex flex-col gap-1.5">
      {line.accounts.map((a) => {
        const kraken = isExchange(a.account_id);
        return (
          <li
            key={a.account_id}
            className="flex items-start justify-between gap-4"
          >
            <span className="min-w-0 break-words">
              {kraken && (
                <Link2
                  aria-hidden="true"
                  className="mr-1 inline h-3.5 w-3.5 align-[-0.125em]"
                />
              )}
              {!a.by_hand && isArchived(a.account_id)
                ? t("investments.line.archived", { name: a.display_name })
                : a.display_name}
              {kraken && (
                <span className="block text-xs text-text-muted">
                  {t("investments.line.syncedFrom")}
                </span>
              )}
            </span>
            <span className="shrink-0 whitespace-nowrap text-right tabular-nums">
              <Sensitive>
                {lineUnits(a.units, instrument.kind, locale)}
              </Sensitive>
            </span>
          </li>
        );
      })}
    </ul>
  );

  const edit = canEdit
    ? {
        editLabel: t("investments.dialog.title.edit", {
          symbol: instrument.symbol,
        }),
        renderEditor: (back: () => void) => (
          <EditUnitsDialog line={line} onClose={back} />
        ),
      }
    : {};

  return (
    <RowViewDialog
      title={title}
      subtitle={
        <div className="flex flex-col gap-2">
          <LineSubtitle line={line} show="holding" flush />
          {soldOut && (
            <p className="flex flex-wrap items-center gap-2">
              <Badge>{t("investments.line.soldOut")}</Badge>
              <span>{t("investments.line.soldOutHint")}</span>
            </p>
          )}
        </div>
      }
      lead={lead}
      // Only Kraken changes a line it alone holds; a sold-out line's hint is its subtitle's.
      note={
        !canEdit && fromKraken ? t("investments.view.krakenOnly") : undefined
      }
      onClose={onClose}
      returnFocus={returnFocus}
      {...edit}
    >
      <DetailList
        items={[
          { label: t("investments.view.units"), value: units },
          { label: t("investments.view.price"), value: priceValue },
          {
            label: t("investments.view.kind"),
            value: t(`investments.kind.${instrument.kind}`),
          },
          {
            label: t("investments.view.isin"),
            value: instrument.isin && (
              <CopyValue
                value={instrument.isin}
                copyLabel={t("investments.view.copyIsin")}
              />
            ),
          },
          { label: t("investments.view.heldIn"), value: heldIn },
        ]}
      />
    </RowViewDialog>
  );
}
