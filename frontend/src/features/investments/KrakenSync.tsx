import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { InfoTip } from "@/shared/ui/InfoTip";
import type { Overview } from "./api";
import { clockTime, when } from "./units";
import { retryPending } from "@/features/accounts/status";

type Exchange = Overview["exchanges"][number];

export type KrakenState =
  | { kind: "refused"; accountId: string }
  | { kind: "limited"; at: string | null }
  /** `retryAt`: Kraken didn't answer and finpanel tries again then, on its own (the earliest
   * try, while every failed account has one). */
  | { kind: "error"; at: string | null; retryAt: string | null }
  | { kind: "disconnected" }
  | { kind: "waiting" }
  | { kind: "ok"; at: string };

/** The oldest sync among these: the figures are as fresh as the stalest account. */
function oldest(list: Exchange[]): string | null {
  const times = list
    .map((e) => e.last_synced_at)
    .filter((at): at is string => at !== null)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return times[0] ?? null;
}

/**
 * What the header says of Kraken: one fragment for every Kraken account, the worst state
 * winning — a refused key, then a sync that failed or was limited, then every account
 * disconnected, then one never synced yet, then the oldest sync's time. Null without any.
 */
export function krakenState(exchanges: Exchange[]): KrakenState | null {
  if (exchanges.length === 0) return null;
  const connected = exchanges.filter((e) => e.connected);
  if (connected.length === 0) return { kind: "disconnected" };
  const refused = connected.find((e) => e.last_sync_status === "credentials");
  if (refused) return { kind: "refused", accountId: refused.account_id };
  const failed = connected.filter((e) => e.last_sync_status === "error");
  if (failed.length > 0) {
    // A try long past its time was cut short: no retry is pending for that account.
    const tries = failed.map((e) =>
      retryPending(e.retry_at) ? (e.retry_at ?? null) : null,
    );
    const retryAt = tries.every((at): at is string => at !== null)
      ? (tries.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null)
      : null;
    return { kind: "error", at: oldest(connected), retryAt };
  }
  if (connected.some((e) => e.last_sync_status === "rate_limited"))
    return { kind: "limited", at: oldest(connected) };
  const at = oldest(connected);
  if (at === null || connected.some((e) => e.last_synced_at === null))
    return { kind: "waiting" };
  return { kind: "ok", at };
}

/**
 * The Kraken fragment of the header's "Updated at 19:23 · Kraken 19:20 ↻": when Kraken last
 * synced, in the same shapes as the prices' time, or what is wrong and, for a refused key,
 * the link to where it is fixed. Plain text, never announced.
 */
export function KrakenSync({ state }: { state: KrakenState }) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const time = (at: string) => {
    const w = when(
      at,
      new Date(),
      displayLocale(i18n.language, locale),
      locale,
    );
    return (
      <Trans
        i18nKey={`investments.updated.kraken.${w.kind}`}
        values={w}
        components={{ time: <time dateTime={at} /> }}
      />
    );
  };
  switch (state.kind) {
    case "refused":
      return (
        <span className="flex flex-wrap items-center gap-x-1.5">
          <span className="text-warning">
            {t("investments.updated.kraken.refused")}
          </span>
          <AppLink
            to="/admin/integrations"
            search={{ replaceKey: state.accountId }}
            className="link"
          >
            {t("investments.updated.kraken.replace")}
          </AppLink>
        </span>
      );
    case "limited":
    case "error":
      return (
        <span className="flex items-center gap-x-1.5">
          <span>
            {state.at
              ? time(state.at)
              : t("investments.updated.kraken.waiting")}
          </span>
          <InfoTip
            tone="warning"
            label={t("investments.updated.kraken.tipLabel")}
            tip={
              state.kind === "limited"
                ? t("investments.updated.kraken.limitedTip")
                : state.retryAt
                  ? t("investments.updated.kraken.retryingTip", {
                      time: clockTime(new Date(state.retryAt), locale),
                    })
                  : t("investments.updated.kraken.errorTip")
            }
          />
        </span>
      );
    case "disconnected":
      return (
        <span className="flex items-center gap-x-1.5">
          <span>{t("investments.updated.kraken.disconnected")}</span>
          <InfoTip
            label={t("investments.updated.kraken.tipLabel")}
            tip={t("investments.updated.kraken.disconnectedTip")}
          />
        </span>
      );
    case "waiting":
      return <span>{t("investments.updated.kraken.waiting")}</span>;
    case "ok":
      return <span>{time(state.at)}</span>;
  }
}
