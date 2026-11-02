import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Lock, Plus } from "lucide-react";
import { useSyncTrackingContext } from "@/features/accounts/syncTrackingContext";
import { ArchiveAccountDialog } from "@/features/accounts/ArchiveAccountDialog";
import { DeleteAccountDialog } from "@/features/accounts/DeleteAccountDialog";
import {
  useAccountMutations,
  useAccounts,
  useArchivedAccounts,
  type Account,
} from "@/features/accounts/useAccounts";
import { ProviderIcon } from "@/features/settings/ProviderIcon";
import {
  DISCLOSURE,
  DISCLOSURE_BODY,
  DISCLOSURE_SUMMARY,
  DisclosureChevron,
} from "@/features/settings/SettingGuide";
import { errorMessage } from "@/shared/api/errorMessage";
import { ShortGuideButton } from "@/shared/guide/ShortGuideButton";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Delayed } from "@/shared/ui/Delayed";
import { Skeleton } from "@/shared/ui/Skeleton";
import {
  isExchange,
  KRAKEN_CARD_ID,
  useKrakenMutations,
  type JobRun,
  type KrakenConnected,
} from "./kraken";
import {
  archivedLineInnerId,
  archivedLineNameId,
  KRAKEN_ARCHIVED_ID,
  KrakenArchivedLine,
} from "./KrakenArchivedLine";
import { KrakenDisconnectDialog } from "./KrakenDisconnectDialog";
import { KrakenKeyForm, type Rekeyed } from "./KrakenKeyForm";
import {
  KrakenKeyLine,
  keyLineInnerId,
  keyLineNameId,
  keyLinePutId,
} from "./KrakenKeyLine";
import {
  KRAKEN_ADD_ANOTHER_ID as ADD_ANOTHER_ID,
  KRAKEN_SHORT_GUIDE,
} from "./krakenGuide/steps";
import { useKrakenLink } from "./useKrakenLink";

/** The open form, opened by a click or a link (so it takes focus): a new key, or a key put on
 *  one line (`again` once that line is disconnected). */
type Open =
  { mode: "connect" } | { mode: "replace"; id: string; again: boolean };

/**
 * Kraken on Admin → Integrations: its keys, one line per Kraken account, as Enable Banking's
 * credentials are kept here (the accounts themselves stay on Accounts, like a bank's). On the
 * left what it is, that the key is read-only and the button to the guide (in the side panel,
 * only when asked for); on the right the lines, then the form for a new key, or "Add another
 * key". With no key at all, the form stands alone. One form open at a time: the others'
 * buttons wait, so a mis-click can't drop a private key Kraken shows only once. Disconnect
 * forgets the key, or with its Delete choice deletes the account and its coins too. Each line
 * shows one action (the key's) and keeps the rest in its ⋯ menu: Disconnect, Archive (as
 * Accounts' ⚙ › Archive, which forgets the key) and Delete (as Accounts' ⚙ › Delete). Archived
 * Kraken accounts wait in a collapsed Archived section at the bottom, each to restore, or from
 * its ⋯ to delete, or to disconnect while it still holds a key.
 */
export function KrakenCard() {
  const { t } = useTranslation();
  const tracking = useSyncTrackingContext();
  const accounts = useAccounts(tracking.boostUntil);
  const archivedQuery = useArchivedAccounts();
  const { restore } = useAccountMutations();
  const { disconnect } = useKrakenMutations();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const readOnlyId = useId();
  const [open, setOpen] = useState<Open | null>(null);
  // The form a link asked for, to bring into view and focus: the one shown while there is no
  // key ("first"), Add another key's ("connect"), or a line's (its account id).
  const [reveal, setReveal] = useState<{ target: string; tick: number }>({
    target: "",
    tick: 0,
  });
  const revealFor = (target: string) =>
    reveal.target === target ? reveal.tick : 0;
  // The always-shown form starts again empty once its key went somewhere (a new generation).
  const [formGen, setFormGen] = useState(0);
  // An element to focus once it is there (after a refetch, or once a dialog has closed).
  const [focusAfter, setFocusAfter] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState<Account | null>(null);
  // A line's ⋯ › Delete: the account's own delete.
  const [deleting, setDeleting] = useState<Account | null>(null);
  // A line's ⋯ › Archive: the account's own archive, asked as Accounts asks it.
  const [archiving, setArchiving] = useState<Account | null>(null);
  // An archived line's Disconnect: only the key, asked plainly (it is archived already).
  const [forgetting, setForgetting] = useState<Account | null>(null);
  const [forgetError, setForgetError] = useState<string | null>(null);
  // The form shown while there is no key line holds something typed (or a question, or a
  // request on its way): a Restore would swap it out for the lines, so the archived lines wait.
  const [firstHeld, setFirstHeld] = useState(false);

  const lines = (accounts.data ?? []).filter(isExchange);
  // `include_archived` lists every account: the archived Kraken ones only.
  const archived = (archivedQuery.data ?? []).filter(
    (a) => isExchange(a) && a.archived_at !== null,
  );
  // Keyed on data, not status: a background refetch that fails keeps the last list (and
  // any open form with what was pasted in it).
  const loaded = accounts.data !== undefined;
  const noKey = loaded && lines.length === 0;
  // A line that went away (archived elsewhere) takes its form with it.
  const openLine =
    open?.mode === "replace" ? lines.find((a) => a.id === open.id) : undefined;
  const shownOpen = open?.mode === "replace" && !openLine ? null : open;

  // A link never replaces a form already open: its pasted key would go. The open form is
  // brought back instead; the person can Cancel it first.
  const openTarget =
    shownOpen?.mode === "replace" ? shownOpen.id : shownOpen ? "connect" : null;
  const revealTarget = (target: string) =>
    setReveal((r) => ({ target, tick: r.tick + 1 }));
  useKrakenLink(accounts.data, () => headingRef.current, {
    replace: (account) => {
      if (openTarget) return revealTarget(openTarget);
      setOpen({
        mode: "replace",
        id: account.id,
        again: account.connection_status === "revoked",
      });
      revealTarget(account.id);
    },
    connect: () => {
      if (lines.length === 0) return revealTarget("first");
      if (openTarget) return revealTarget(openTarget);
      setOpen({ mode: "connect" });
      revealTarget("connect");
    },
  });

  // `#kraken` (Accounts' Manage keys): the router's own hash scroll runs before this card's
  // lines have loaded, so the card brings itself into view once, when they first arrive.
  const landed = useRef(false);
  useEffect(() => {
    if (!loaded || landed.current) return;
    landed.current = true;
    if (window.location.hash === `#${KRAKEN_CARD_ID}`)
      headingRef.current?.scrollIntoView?.({ block: "start" });
  }, [loaded]);

  useEffect(() => {
    if (!focusAfter) return;
    const el = document.getElementById(focusAfter);
    if (!el) return;
    setFocusAfter(null);
    // A tick later: a dialog that just closed hands focus back to its opener first.
    setTimeout(() => el.focus(), 0);
  }, [focusAfter, accounts.data, archivedQuery.data, shownOpen]);

  // The sync a new key queued is followed: the line says Syncing until it ends, and Sync all
  // follows it too. Its end goes unsaid when clean ("Kraken connected" was said).
  function follow(account: Rekeyed, run: JobRun) {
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
  }

  function connected(out: KrakenConnected) {
    follow(out.account, out.sync_run);
    setOpen(null);
    setFormGen((n) => n + 1);
    setFocusAfter(keyLineNameId(out.account.id));
  }

  function replaced(account: Rekeyed, run: JobRun) {
    follow(account, run);
    setOpen(null);
    setFormGen((n) => n + 1);
    // An archived account (a twin the question named) has no key line, only one in the
    // collapsed Archived section: the card's heading.
    setFocusAfter(
      lines.some((a) => a.id === account.id)
        ? keyLinePutId(account.id)
        : KRAKEN_CARD_ID,
    );
  }

  function cancel() {
    if (!shownOpen) return;
    setOpen(null);
    setFocusAfter(
      shownOpen.mode === "replace"
        ? keyLinePutId(shownOpen.id)
        : ADD_ANOTHER_ID,
    );
  }

  // The dialogs are unmounted, not closed, so the browser gives no focus back: a cancelled
  // Disconnect or Delete account returns to the line's button that opened it.
  function dismissed(account: Account) {
    setDisconnecting(null);
    setDeleting(null);
    setArchiving(null);
    setForgetting(null);
    setForgetError(null);
    setFocusAfter(
      account.archived_at !== null
        ? archivedLineInnerId(account.id)
        : keyLineInnerId(account.id),
    );
  }

  // Disconnect kept the account: its line now offers Connect again, in the same slot.
  function disconnected(account: Account) {
    setDisconnecting(null);
    setFocusAfter(keyLinePutId(account.id));
  }

  // The account went (deleted), and its line with it: focus goes to the
  // next line's name, else Add another key, else the first form's API key field.
  function removed(account: Account) {
    setDisconnecting(null);
    setDeleting(null);
    const at = lines.findIndex((a) => a.id === account.id);
    const next = lines[at + 1];
    if (next) setFocusAfter(keyLineNameId(next.id));
    else if (lines.length > 1) setFocusAfter(ADD_ANOTHER_ID);
    else revealTarget("first");
  }

  // Archived (its ⋯ › Archive, or Delete's Archive instead), the line moves down into the
  // Archived section: focus goes to the next line's name, else Add another key, else (it was
  // the only line, and the first form takes the lines' place) the Archived summary.
  function archivedLine(account: Account) {
    setArchiving(null);
    setDeleting(null);
    const at = lines.findIndex((a) => a.id === account.id);
    const next = lines[at + 1];
    if (next) setFocusAfter(keyLineNameId(next.id));
    else if (lines.length > 1) setFocusAfter(ADD_ANOTHER_ID);
    else setFocusAfter(KRAKEN_ARCHIVED_ID);
  }

  // Restored, the account is back among the keys (disconnected, archiving forgot its key):
  // focus goes to its line's Connect again once it is there.
  async function restored(account: Account) {
    try {
      await restore.mutateAsync(account.id);
    } catch {
      return; // the mutation's own toast says what went wrong
    }
    setFocusAfter(keyLinePutId(account.id));
  }

  // An archived line deleted: focus goes to the next archived line's name, else the section's
  // summary while lines are left, else (the section gone with it) the card's heading.
  function removedArchived(account: Account) {
    setDeleting(null);
    const at = archived.findIndex((a) => a.id === account.id);
    const next = archived[at + 1];
    if (next) setFocusAfter(archivedLineNameId(next.id));
    else if (archived.length > 1) setFocusAfter(KRAKEN_ARCHIVED_ID);
    else setFocusAfter(KRAKEN_CARD_ID);
  }

  // An archived line's key forgotten: the line stays, now offering Delete in the same slot.
  async function forget(account: Account) {
    setForgetError(null);
    try {
      await disconnect.mutateAsync({
        id: account.id,
        name: account.display_name,
      });
    } catch (err) {
      setForgetError(errorMessage(err, t));
      return;
    }
    setForgetting(null);
    setFocusAfter(archivedLineInnerId(account.id));
  }

  // What an archived line's buttons wait for: an open form, the first form holding something,
  // or a Restore on its way (one at a time: each lands, and takes focus, in turn).
  const archivedWait = !!shownOpen || (noKey && firstHeld) || restore.isPending;

  const formProps = {
    describedBy: readOnlyId,
    onReplaced: replaced,
  };

  let right;
  if (accounts.isError && !loaded) {
    // Never an empty form here: it would read as "no key".
    right = (
      <Alert tone="danger" role="status">
        {t("accounts.kraken.card.loadError")}
      </Alert>
    );
  } else if (!loaded) {
    right = (
      <Delayed>
        <div aria-hidden="true" className="flex flex-col gap-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      </Delayed>
    );
  } else if (noKey) {
    right = (
      <KrakenKeyForm
        {...formProps}
        key={formGen}
        mode="connect"
        revealRequest={revealFor("first")}
        onDirtyChange={setFirstHeld}
        onConnected={connected}
      />
    );
  } else {
    right = (
      <>
        <ul
          aria-label={t("accounts.kraken.card.keys")}
          className="flex flex-col divide-y divide-border [container-type:inline-size]"
        >
          {lines.map((account) => {
            const editing =
              shownOpen?.mode === "replace" && shownOpen.id === account.id;
            return (
              <KrakenKeyLine
                key={account.id}
                account={account}
                syncing={tracking.state(account.id)?.phase === "polling"}
                editing={editing}
                disabled={!!shownOpen && !editing}
                onPutKey={() =>
                  setOpen({
                    mode: "replace",
                    id: account.id,
                    again: account.connection_status === "revoked",
                  })
                }
                onDisconnect={() => setDisconnecting(account)}
                onArchive={() => setArchiving(account)}
                onDelete={() => setDeleting(account)}
              >
                {editing && shownOpen.mode === "replace" && (
                  <KrakenKeyForm
                    {...formProps}
                    key={account.id}
                    mode="replace"
                    account={account}
                    again={shownOpen.again}
                    autoFocus
                    revealRequest={revealFor(account.id)}
                    onCancel={cancel}
                  />
                )}
              </KrakenKeyLine>
            );
          })}
        </ul>
        <div className="border-t border-border pt-3">
          {shownOpen?.mode === "connect" ? (
            // In the button's place: below what was clicked, never above it.
            <KrakenKeyForm
              {...formProps}
              mode="connect"
              autoFocus
              revealRequest={revealFor("connect")}
              onCancel={cancel}
              onConnected={connected}
            />
          ) : (
            <div className="flex justify-end">
              <Button
                id={ADD_ANOTHER_ID}
                variant="secondary"
                size="sm"
                icon={<Plus aria-hidden="true" className="h-4 w-4" />}
                disabled={!!shownOpen}
                onClick={() => setOpen({ mode: "connect" })}
              >
                {t("accounts.kraken.card.addAnother")}
              </Button>
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <section
      aria-labelledby={KRAKEN_CARD_ID}
      // Two columns by the card's own width: a docked guide narrows the page, not the window.
      className={`flex flex-col gap-4 [container-type:inline-size] ${CARD} ${CARD_PADDING} xl:col-span-2`}
    >
      <h2
        ref={headingRef}
        id={KRAKEN_CARD_ID}
        tabIndex={-1}
        className="flex scroll-mt-4 items-center gap-2 text-base font-semibold text-text"
      >
        <ProviderIcon provider="kraken" />
        {t("settings.providers.kraken")}
      </h2>
      <div className="grid gap-x-8 gap-y-5 text-sm [@container(min-width:48rem)]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <p className="max-w-prose text-text-muted">
            {t("accounts.kraken.card.intro")}
          </p>
          <p
            id={readOnlyId}
            className="flex items-center gap-1.5 text-xs text-text-muted"
          >
            <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            {t("accounts.kraken.card.readOnly")}
          </p>
          <ShortGuideButton guide={KRAKEN_SHORT_GUIDE} />
        </div>
        {/* The lines and their buttons span the column, so the action slots end at the
            card's edge like the other cards' buttons; the form caps only its fields. */}
        <div className="flex w-full min-w-0 flex-col gap-3">
          {right}
          {accounts.isError && loaded && (
            // Calm, and below: never above a form someone may be typing in. The lines and
            // any open form stay as they were.
            <Alert tone="warning" role="status">
              {t("accounts.kraken.card.refreshError")}
            </Alert>
          )}
          {archived.length > 0 && (
            // Last, and closed until asked for: housekeeping, below everything above.
            <details className={DISCLOSURE}>
              <summary id={KRAKEN_ARCHIVED_ID} className={DISCLOSURE_SUMMARY}>
                <DisclosureChevron />
                <span>
                  {t("accounts.kraken.card.archived", {
                    count: archived.length,
                  })}
                </span>
              </summary>
              <div className={DISCLOSURE_BODY}>
                <ul
                  aria-label={t("accounts.kraken.card.archivedList")}
                  className="flex flex-col divide-y divide-border [container-type:inline-size]"
                >
                  {archived.map((account) => (
                    <KrakenArchivedLine
                      key={account.id}
                      account={account}
                      disabled={archivedWait}
                      restoring={
                        restore.isPending && restore.variables === account.id
                      }
                      onDelete={() => setDeleting(account)}
                      onDisconnect={() => setForgetting(account)}
                      onRestore={() => void restored(account)}
                    />
                  ))}
                </ul>
              </div>
            </details>
          )}
        </div>
      </div>
      {disconnecting && (
        <KrakenDisconnectDialog
          key={disconnecting.id}
          account={disconnecting}
          onClose={() => dismissed(disconnecting)}
          onDone={(kind) =>
            kind === "keep"
              ? disconnected(disconnecting)
              : removed(disconnecting)
          }
        />
      )}
      {deleting && (
        <DeleteAccountDialog
          key={deleting.id}
          account={deleting}
          onClose={() => dismissed(deleting)}
          onDeleted={() =>
            deleting.archived_at !== null
              ? removedArchived(deleting)
              : removed(deleting)
          }
          onArchived={() => archivedLine(deleting)}
        />
      )}
      {archiving && (
        <ArchiveAccountDialog
          key={archiving.id}
          account={archiving}
          onCancel={() => dismissed(archiving)}
          onArchived={() => archivedLine(archiving)}
        />
      )}
      {forgetting && (
        <ConfirmDialog
          open
          title={t("accounts.kraken.disconnect.title", {
            name: forgetting.display_name,
          })}
          body={t("accounts.kraken.disconnect.body")}
          confirmLabel={t("accounts.kraken.disconnect.confirm")}
          loading={disconnect.isPending}
          error={forgetError}
          onConfirm={() => void forget(forgetting)}
          onCancel={() => dismissed(forgetting)}
        />
      )}
    </section>
  );
}
