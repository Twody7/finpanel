import type { Line } from "./api";
import { EditUnitsDialog } from "./EditUnitsDialog";
import { HistoryDialog } from "./HistoryDialog";
import { useReturnFocus } from "./holdingParts";
import { RelistDialog } from "./RelistDialog";
import { TradeDialog } from "./TradeDialog";

/** What a row's ⋯ menu offers: Edit units, History. */
export type MenuAction = "edit" | "history";

/**
 * Which dialog the page opens, and on which line: Trade (the Holdings header and the empty
 * state), a row's Buy ("more") and Sell ("sold"), the row menu's two, and Change market (a
 * never-priced line's notice).
 */
export type HoldingRequest =
  | { mode: "trade" }
  | { mode: "more" | "sold" | MenuAction | "relist"; line: Line };

/** The page's controls call these; each opens `HoldingDialog` with its request. */
export type HoldingActions = {
  trade: () => void;
  buy: (line: Line) => void;
  sell: (line: Line) => void;
  menu: (line: Line, action: MenuAction) => void;
  relist: (line: Line) => void;
};

/**
 * The one dialog behind every holding action (modes trade, more, sold, edit, history and
 * relist), mounted only while open. Closing returns focus to the control that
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
    case "trade":
      return <TradeDialog mode="trade" onClose={onClose} />;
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
