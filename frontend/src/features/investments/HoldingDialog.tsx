import type { Line } from "./api";
import { EditUnitsDialog } from "./EditUnitsDialog";
import { HistoryDialog } from "./HistoryDialog";
import { useReturnFocus } from "./holdingParts";
import { RelistDialog } from "./RelistDialog";
import { TradeDialog } from "./TradeDialog";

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
 * history and relist), mounted only while open. Closing returns focus to the control that
 * opened it, or to the Holdings heading when that control has gone with its line.
 */
export function HoldingDialog({
  request,
  onClose,
}: {
  request: HoldingRequest;
  onClose: () => void;
}) {
  useReturnFocus();
  switch (request.mode) {
    case "buy":
      return <TradeDialog mode="buy" onClose={onClose} />;
    case "more":
    case "sold":
      return (
        <TradeDialog
          mode={request.mode}
          line={request.line}
          onClose={onClose}
        />
      );
    case "edit":
      return <EditUnitsDialog line={request.line} onClose={onClose} />;
    case "history":
      return <HistoryDialog line={request.line} onClose={onClose} />;
    case "relist":
      return <RelistDialog line={request.line} onClose={onClose} />;
  }
}
