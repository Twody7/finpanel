import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Archive, KeyRound, Trash2, Unplug } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import type { Account } from "@/features/accounts/useAccounts";
import { formatDate, formatRelative } from "@/shared/format";
import { ActionMenu, type ActionMenuItem } from "@/shared/ui/ActionMenu";
import { Badge } from "@/shared/ui/Badge";
import { Button, Spinner } from "@/shared/ui/Button";
import { InfoTip } from "@/shared/ui/InfoTip";

/** The line's name: where focus lands once a first key has connected it. */
export const keyLineNameId = (accountId: string) =>
  `kraken-key-${accountId}-name`;
/** The line's one shown action (Replace key, or Connect again): where focus goes back to. */
export const keyLinePutId = (accountId: string) =>
  `kraken-key-${accountId}-put`;
/** The line's ⋯ button (Disconnect, Archive, Delete): where a cancelled dialog returns. */
export const keyLineInnerId = (accountId: string) =>
  `kraken-key-${accountId}-inner`;

const STATUS_LINE = "flex flex-wrap items-center gap-x-2 gap-y-1";

/**
 * One Kraken key on the Integrations card: the account it syncs, the key's state, and its two
 * fixed slots: the one action shown, which puts a key on the account (Replace key, or Connect
 * again once disconnected), then the ⋯ menu outermost (Disconnect while it holds a key,
 * Archive, then Delete), which every line has, so the column never jumps from line to line.
 * At a narrow container the buttons drop under the name, right-aligned. While this line's form is
 * open (`children`, under it) its buttons go, as a setting's Replace does; while another
 * form is open they wait (`disabled`), so a mis-click can't drop a pasted private key.
 */
export function KrakenKeyLine({
  account,
  syncing,
  editing,
  disabled,
  onPutKey,
  onDisconnect,
  onArchive,
  onDelete,
  children,
}: {
  account: Account;
  /** Its sync is running (the first one, after a new key, or Sync all). */
  syncing: boolean;
  /** This line's form is open, under it. */
  editing: boolean;
  /** Another form is open. */
  disabled: boolean;
  onPutKey: () => void;
  onDisconnect: () => void;
  onArchive: () => void;
  /** The account's own delete. */
  onDelete: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const name = account.display_name;
  const status = account.connection_status;
  const revoked = status === "revoked";
  const refused = status === "failed";

  let badge: ReactNode;
  let fragment: ReactNode;
  if (revoked) {
    badge = <Badge>{t("accounts.connection.disconnected")}</Badge>;
    fragment = (
      <span className="text-xs text-text-muted">
        {t("accounts.kraken.card.disconnectedHint")}
      </span>
    );
  } else {
    badge = refused ? (
      <Badge tone="danger">{t("accounts.kraken.badge.refused")}</Badge>
    ) : (
      <Badge tone="success">{t("accounts.connection.badge.active")}</Badge>
    );
    fragment = syncing ? (
      <Badge tone="info" icon={<Spinner className="h-3 w-3" />}>
        {t("accounts.sync.running")}
      </Badge>
    ) : (
      <SyncedAt at={account.last_synced_at} last={refused} />
    );
  }
  const problem =
    !revoked && !refused && !syncing
      ? account.last_sync_status === "rate_limited"
        ? "investments.updated.kraken.limitedTip"
        : account.last_sync_status === "error"
          ? "investments.updated.kraken.errorTip"
          : null
      : null;

  return (
    <li className="flex flex-col gap-3 py-3 first:pt-0">
      <div className="flex flex-col gap-2 [@container(min-width:30rem)]:flex-row [@container(min-width:30rem)]:items-start [@container(min-width:30rem)]:justify-between [@container(min-width:30rem)]:gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <p
            id={keyLineNameId(account.id)}
            tabIndex={-1}
            className="break-words font-medium text-text"
          >
            {name}
          </p>
          <div className={STATUS_LINE}>
            {badge}
            {fragment}
            {problem && (
              <InfoTip
                tone="warning"
                label={t("investments.updated.kraken.tipLabel")}
                tip={t(problem)}
              />
            )}
          </div>
          {refused && (
            <p className="max-w-prose text-xs text-text-muted">
              {account.last_sync_error || t("accounts.kraken.refusedFallback")}
            </p>
          )}
        </div>
        {!editing && (
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            <Button
              id={keyLinePutId(account.id)}
              variant="secondary"
              size="sm"
              icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}
              aria-label={t(
                revoked
                  ? "accounts.kraken.connectAgainNamed"
                  : "accounts.kraken.replaceKeyNamed",
                { name },
              )}
              disabled={disabled}
              onClick={onPutKey}
            >
              {t(
                revoked
                  ? "accounts.kraken.connectAgain"
                  : "accounts.kraken.replaceKey",
              )}
            </Button>
            <ActionMenu
              triggerId={keyLineInnerId(account.id)}
              label={t("accounts.kraken.moreNamed", { name })}
              disabled={disabled}
              items={
                [
                  ...(revoked
                    ? []
                    : [
                        {
                          label: t("accounts.connection.disconnect"),
                          icon: (
                            <Unplug aria-hidden="true" className="h-4 w-4" />
                          ),
                          onSelect: onDisconnect,
                        },
                      ]),
                  {
                    label: t("accounts.manage.archive"),
                    icon: <Archive aria-hidden="true" className="h-4 w-4" />,
                    onSelect: onArchive,
                  },
                  {
                    label: t("accounts.kraken.deleteAccount"),
                    icon: <Trash2 aria-hidden="true" className="h-4 w-4" />,
                    onSelect: onDelete,
                    danger: true,
                    separatorBefore: true,
                  },
                ] satisfies ActionMenuItem[]
              }
            />
          </div>
        )}
      </div>
      {children}
    </li>
  );
}

/** "Synced 5 min ago" ("Last synced …" once the key was refused), or "No sync yet". */
function SyncedAt({ at, last }: { at: string | null; last: boolean }) {
  const { i18n, t } = useTranslation();
  const locale = useLocale();
  if (!at)
    return (
      <span className="text-xs text-text-muted">
        {t("accounts.sync.waitingStatus")}
      </span>
    );
  return (
    <span className="text-xs text-text-muted">
      <Trans
        i18nKey={last ? "accounts.sync.lastSynced" : "accounts.sync.ok"}
        values={{ relative: formatRelative(at, i18n.language) }}
        components={{
          time: <time dateTime={at} title={formatDate(at, locale)} />,
        }}
      />
    </span>
  );
}
