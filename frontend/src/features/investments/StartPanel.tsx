import { useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, TrendingUp } from "lucide-react";
import { ConnectKrakenDialog } from "@/features/accounts/ConnectKrakenDialog";
import { useSyncTrackingContext } from "@/features/accounts/syncTrackingContext";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ImportButton, TradeButton } from "./HoldingsCard";

/**
 * A household with no holdings yet: what the page will show and the ways to start. Trade
 * (which opens on Buy: nothing is held to sell), the primary action, and under it Import, a
 * broker's export as a one-time start (Ruling 81), and Connect Kraken, which opens its dialog
 * here. Once Kraken's first sync has brought the coins, the page shows them by itself; the
 * button spins until then.
 */
export function StartPanel({
  onTrade,
  onImport,
  onKrakenConnected,
}: {
  onTrade: () => void;
  onImport?: () => void;
  /** Kraken was connected from here: where focus goes next. */
  onKrakenConnected?: () => void;
}) {
  const { t } = useTranslation();
  const tracking = useSyncTrackingContext();
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState<string | null>(null);
  const firstSync = syncing ? tracking.state(syncing) : undefined;

  function followed(
    account: { id: string; display_name: string },
    run: { id: string },
  ) {
    setConnecting(false);
    setSyncing(account.id);
    tracking.start(
      [
        {
          accountId: account.id,
          runId: run.id,
          name: account.display_name,
          exchange: true,
        },
      ],
      [],
      { quiet: true },
    );
    onKrakenConnected?.();
  }
  return (
    <>
      <EmptyState
        icon={<TrendingUp />}
        titleAs="h2"
        title={t("investments.empty.title")}
        body={t("investments.empty.body")}
        action={
          <div className="flex flex-col items-center gap-2">
            <TradeButton onClick={onTrade} />
            {onImport && <ImportButton onClick={onImport} />}
            {onKrakenConnected && (
              <Button
                variant="secondary"
                icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}
                loading={firstSync?.phase === "polling"}
                onClick={() => setConnecting(true)}
              >
                {t("accounts.kraken.connect")}
              </Button>
            )}
          </div>
        }
      />
      {connecting && (
        <ConnectKrakenDialog
          mode="connect"
          onClose={() => setConnecting(false)}
          onConnected={(out) => followed(out.account, out.sync_run)}
          // The key turned out to be a disconnected Kraken account's, connected again.
          onReplaced={followed}
        />
      )}
    </>
  );
}
