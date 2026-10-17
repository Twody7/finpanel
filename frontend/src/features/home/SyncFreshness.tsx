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
 * transactions", or, in a few words, what keeps it from being current with where to fix it. The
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
  const reasonId = useId();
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
  const link = (to: string, label: string) => (
    <>
      {" "}
      <AppLink to={to} className="link">
        {label}
      </AppLink>
    </>
  );

  // One short line, so the row keeps its height and its button beside it: the full reason
  // is in the batch's toast and on Accounts.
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
          {t("home.sync.reconnect")}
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
          {t("home.sync.failed")}
          {link("/admin/accounts", t("home.sync.openAccounts"))}
        </>
      );
      break;
    case "notConfigured":
      text = (
        <>
          {t("home.sync.failed")}
          {link("/admin/integrations", t("home.sync.openIntegrations"))}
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

  // Why the button can't act, in full, for the button's description only.
  const reason = !status.blocked
    ? null
    : status.kind === "reconnect"
      ? t("home.sync.reconnectReason", {
          names: listNames(status.names, i18n.language),
        })
      : t("home.sync.rateLimitedReason");

  return (
    // A <dd> of the figure's own group, so the band's <dl> stays valid. It decides by its
    // own width: from 21rem the status and the button share one line; narrower (a phone, two
    // columns, the one-row band on a wide screen) the button always has its own line, on the
    // right. Either way the height is reserved from the band's first paint, whatever the
    // status says, so the band never moves when it changes.
    <dd className="mt-2 [container-type:inline-size]">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 [@container(max-width:21rem)]:min-h-[3.75rem]">
        <p
          className={`flex min-w-0 items-center gap-2 text-sm [@container(max-width:21rem)]:basis-full ${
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
        {reason && (
          <span id={reasonId} className="sr-only">
            {reason}
          </span>
        )}
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
          loading={busy}
          disabled={status.blocked}
          aria-label={t("home.sync.buttonLabel")}
          aria-describedby={reason ? reasonId : undefined}
          onClick={run}
        >
          {t("home.sync.button")}
        </Button>
        <span role="status" className="sr-only">
          {status.kind === "syncing" && t("home.sync.live")}
        </span>
      </div>
    </dd>
  );
}
