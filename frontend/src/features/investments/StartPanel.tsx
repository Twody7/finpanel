import { useTranslation } from "react-i18next";
import { KeyRound, TrendingUp } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { buttonClass } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ImportButton, TradeButton } from "./HoldingsCard";

/**
 * A household with no holdings yet: what the page will show and the ways to start. Trade
 * (which opens on Buy: nothing is held to sell), the primary action, and under it Import, a
 * broker's export as a one-time start (Ruling 81), and Connect Kraken, a link to the Kraken
 * card on Admin → Integrations with its form ready: connecting has one home. Once Kraken's
 * first sync has brought the coins, this page shows them by itself.
 */
export function StartPanel({
  onTrade,
  onImport,
}: {
  onTrade: () => void;
  onImport?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={<TrendingUp />}
      titleAs="h2"
      title={t("investments.empty.title")}
      body={t("investments.empty.body")}
      action={
        <div className="flex flex-col items-center gap-2">
          <TradeButton onClick={onTrade} tour="investments.trade" />
          {onImport && (
            <ImportButton onClick={onImport} tour="investments.import" />
          )}
          <AppLink
            to="/admin/integrations"
            search={{ kraken: "connect" }}
            className={buttonClass("secondary")}
            data-tour="investments.kraken"
          >
            <KeyRound aria-hidden="true" className="h-4 w-4" />
            {t("accounts.kraken.dialog.title")}
          </AppLink>
        </div>
      }
    />
  );
}
