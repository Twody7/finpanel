import { useId, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { listNames } from "@/features/accounts/syncSummary";
import { useSyncTrackingContext } from "@/features/accounts/syncTrackingContext";
import { useSyncAll } from "@/features/accounts/useSyncAll";
import type { Account } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import { formatDate, formatRelative } from "@/shared/format";
import { Button } from "@/shared/ui/Button";
import { useNow } from "@/shared/useNow";
import { homeSyncStatus, type HomeSyncKind } from "./homeSyncStatus";

type Tone = "success" | "warning" | "danger" | null;

const TONE: Record<HomeSyncKind, Tone> = {
  syncing: null,
  justSynced: "success",
  reconnect: "danger",
  rateLimited: "warning",
  failed: "danger",
  notConfigured: "danger",
  stale: "warning",
  fresh: null,
  none: null,
};
const DOT: Record<Exclude<Tone, null>, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};
const TEXT: Record<Exclude<Tone, null>, string> = {
  success: "text-text-muted",
  warning: "text-warning",
  danger: "text-danger",
};

/**
 * How fresh a Home figure is, and the household's Sync all beside it: "Synced 23 minutes ago"
 * with a Sync button, "Syncing" while runs are followed, then "Synced just now · N new
 * transactions", or the problem that keeps it from being current with where to fix it. The
 * figure's accounts (`accounts`) decide the status; Sync still syncs every bank account, as
 * Accounts' Sync all does (`all` names them in the toast). Nothing when none of the figure's
 * accounts can sync.
 *
 * The visible text is not live (it would be read twice): a separate polite region says
 * "Syncing bank accounts" for the length of a batch, and the batch's toast gives the outcome.
 * The relative time ticks each minute.
 */
export function SyncFreshness({
  accounts,
  all,
}: {
  accounts: Account[];
  all: Account[];
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const tracking = useSyncTrackingContext();
  const { run, busy } = useSyncAll(all);
  const statusId = useId();
  // Only re-renders each minute: a sync that lands between ticks is newer than the tick, so
  // the time is read afresh here rather than taken from the clock's last value.
  useNow(60_000);
  const now = Date.now();
  const status = homeSyncStatus(accounts, { ...tracking, busy }, now);
  if (!status) return null;

  const tone = TONE[status.kind];
  const at = status.at;
  const time = at
    ? {
        values: { relative: formatRelative(at, i18n.language, new Date(now)) },
        components: {
          time: <time dateTime={at} title={formatDate(at, locale)} />,
        },
      }
    : null;
  const names = listNames(status.names, i18n.language);
  const link = (to: string, label: string) => (
    <>
      {" "}
      <AppLink to={to} className="link">
        {label}
      </AppLink>
    </>
  );

  let text: ReactNode;
  switch (status.kind) {
    case "syncing":
      text = t("home.sync.syncing");
      break;
    case "justSynced":
      text =
        status.created > 0
          ? t("home.sync.justSyncedNew", { count: status.created })
          : t("home.sync.justSyncedNone");
      break;
    case "reconnect":
      text = (
        <>
          {t("home.sync.reconnect", { names })}
          {link("/admin/accounts", t("home.sync.reconnectLink"))}
        </>
      );
      break;
    case "rateLimited":
      text = time ? (
        <Trans i18nKey="home.sync.rateLimited" {...time} />
      ) : (
        t("home.sync.rateLimitedNever")
      );
      break;
    case "failed":
      text = (
        <>
          {time ? (
            <Trans
              i18nKey="home.sync.failed"
              values={{ ...time.values, names }}
              components={time.components}
            />
          ) : (
            t("home.sync.failedNever", { names })
          )}
          {link("/admin/accounts", t("home.sync.failedLink"))}
        </>
      );
      break;
    case "notConfigured":
      text = (
        <>
          {t("home.sync.notConfigured", { detail: status.detail })}
          {link("/admin/integrations", t("home.sync.notConfiguredLink"))}
        </>
      );
      break;
    case "stale":
    case "fresh":
      text = <Trans i18nKey={`home.sync.${status.kind}`} {...time!} />;
      break;
    default:
      text = t("home.sync.none");
  }

  return (
    // The row's height is reserved from the band's first paint, so nothing below it moves
    // when its content changes. The button drops to its own line, still on the right, only
    // when a long status leaves it no room.
    <div className="mt-3 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
      <p
        id={statusId}
        className={`flex min-w-0 items-center gap-2 text-sm ${
          tone ? TEXT[tone] : "text-text-muted"
        }`}
      >
        {tone && (
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full ${DOT[tone]}`}
          />
        )}
        <span>{text}</span>
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="ml-auto"
        icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
        loading={busy}
        disabled={status.blocked}
        aria-label={t("home.sync.buttonLabel")}
        // While it can't act, the status says why.
        aria-describedby={status.blocked ? statusId : undefined}
        onClick={run}
      >
        {t("home.sync.button")}
      </Button>
      <span role="status" className="sr-only">
        {status.kind === "syncing" && t("home.sync.live")}
      </span>
    </div>
  );
}
