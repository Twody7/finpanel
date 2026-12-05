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
 * How fresh Home's headline figure is, and the household's Sync all as a large button beneath: "Synced 23 minutes ago"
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
    // A <dd> of the hero's own group, so its <dl> stays valid, at the hero's foot. It decides
    // by its own width: from 40rem the status sits left of the button; narrower, the status
    // has its line and the button takes the full width beneath. Its height is the same
    // whatever the status says, so the hero never moves when it changes.
    <dd className="mt-auto pt-5 [container-type:inline-size]">
      <div className="flex flex-col gap-3 [@container(min-width:40rem)]:flex-row [@container(min-width:40rem)]:items-center">
        <p
          className={`flex min-h-5 min-w-0 items-center gap-2 text-sm ${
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
          // Home's one headline action: syncing destroys nothing and is what Home is opened
          // for. Blue, never green.
          size="lg"
          className="w-full [@container(min-width:40rem)]:ml-auto [@container(min-width:40rem)]:w-auto [@container(min-width:40rem)]:min-w-40"
          icon={<RefreshCw aria-hidden="true" className="h-5 w-5" />}
          loading={busy}
          // aria-disabled, not disabled: the button stays in the tab order, so its reason
          // (aria-describedby) is heard.
          aria-disabled={status.blocked || undefined}
          aria-label={t("home.sync.buttonLabel")}
          aria-describedby={reason ? reasonId : undefined}
          onClick={status.blocked ? undefined : run}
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
