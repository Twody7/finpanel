import { useTranslation } from "react-i18next";
import { TrendingUp } from "lucide-react";
import { EmptyState } from "@/shared/ui/EmptyState";
import { TradeButton } from "./HoldingsCard";

/**
 * A household with no holdings yet: what the page will show and the one way to start that
 * works for every broker, Trade (which opens on Buy: nothing is held to sell). Only what
 * works: no disabled buttons for ways to start that a later version adds (imports, a synced
 * exchange); they join this panel then, under the primary action.
 */
export function StartPanel({ onTrade }: { onTrade: () => void }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={<TrendingUp />}
      titleAs="h2"
      title={t("investments.empty.title")}
      body={t("investments.empty.body")}
      action={<TradeButton onClick={onTrade} />}
    />
  );
}
