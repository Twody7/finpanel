import { Trans, useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Sensitive } from "@/shared/ui/Sensitive";
import type { Line } from "./api";
import { formatPrice, lineUnits } from "./units";

/** What a row's menu offers: Sold, Edit units, History. */
export type MenuAction = "sold" | "edit" | "history";

/**
 * Which dialog the page opens, and on which line: Record a buy (the Holdings header and the
 * empty state), Bought more (a row's button), the row menu's three, and Choose another market
 * (a never-priced line's notice).
 */
export type HoldingRequest =
  { mode: "buy" } | { mode: "more" | MenuAction | "relist"; line: Line };

/** The page's controls call these; each opens `HoldingDialog` with its request. */
export type HoldingActions = {
  recordBuy: () => void;
  buyMore: (line: Line) => void;
  menu: (line: Line, action: MenuAction) => void;
  relist: (line: Line) => void;
};

/**
 * The one dialog behind every holding action (UX review §2: modes buy, more, sold, edit,
 * history and relist), mounted only while open.
 *
 * SEAM (Task 10): this is the frame the page opens today: the mode's title and, for a line,
 * what is held of it. Task 10 builds the forms, the search, History and Choose another
 * market inside it, keeping the `request` / `onClose` contract the page relies on.
 */
export function HoldingDialog({
  request,
  onClose,
}: {
  request: HoldingRequest;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const line = request.mode === "buy" ? null : request.line;
  const title = line
    ? t(`investments.dialog.title.${request.mode}`, {
        symbol: line.instrument.symbol,
      })
    : t("investments.dialog.title.buy");
  return (
    <Dialog open onClose={onClose} title={title} size="md">
      {line && (
        <p className="-mt-3 text-sm text-text-muted">
          {[
            line.instrument.name,
            line.instrument.kind === "crypto" ? null : line.instrument.exchange,
          ]
            .filter(Boolean)
            .join(" · ")}
          {" · "}
          <Trans
            i18nKey="investments.dialog.youHold"
            values={{
              units: lineUnits(line.units, line.instrument.kind, locale),
            }}
            components={{ units: <Sensitive>{null}</Sensitive> }}
          />
          {line.price &&
            ` · ${t("investments.dialog.today", {
              price: formatPrice(
                line.price.amount,
                line.price.currency,
                locale,
              ),
            })}`}
        </p>
      )}
      <div className="flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          {t("common.close")}
        </Button>
      </div>
    </Dialog>
  );
}
