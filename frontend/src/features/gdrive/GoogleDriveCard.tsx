import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, CheckCircle2, ExternalLink } from "lucide-react";
import { useGuide } from "@/app/guide";
import { useBackupStatus } from "@/features/backup/useBackup";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { ConnectDialog, type ConnectResult } from "./ConnectDialog";
import { preloadGdriveGuide } from "./guide/GdriveGuidePanel";
import { connectionProblem } from "./messages";
import {
  DEFAULT_FOLDER,
  useDisconnect,
  useGdriveStatus,
  type GdriveStatus,
} from "./useGdrive";

type Props = {
  /** The group's fields and its Save / Test row, rendered by IntegrationsForm (it owns the drafts). */
  clientIdField: ReactNode;
  clientSecretField: ReactNode;
  actions: ReactNode;
  /** The client ID or secret has unsaved edits: connecting uses the saved ones. */
  credentialsDirty: boolean;
  /**
   * The connection was made, remade or dropped: what was said about the old one (the Test
   * connection sentence beside Save) no longer holds.
   */
  onConnectionChange?: () => void;
};

type Opened = {
  mode: "connect" | "reconnect";
  folderName: string;
  problem?: "revoked" | "folder_missing";
};

/**
 * The Google Drive card: what it is (left), the person's own OAuth client and its Save row
 * (right) and, across both, the connection: its state and what it says on the left, its
 * actions in the right-hand lane under Save. Its state is "Not working" when the backups'
 * Drive status reports a connection problem (revoked, folder gone, client refused); upload
 * problems are the Backups tab's.
 */
export function GoogleDriveCard({
  clientIdField,
  clientSecretField,
  actions,
  credentialsDirty,
  onConnectionChange,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const toast = useToast();
  const status = useGdriveStatus();
  const backup = useBackupStatus();
  const disconnect = useDisconnect();
  const headingId = useId();
  const hintId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const connectRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const focusAfterDialog = useRef<"opener" | "heading" | null>(null);
  const focusAfterDisconnect = useRef(false);
  const wasConnected = useRef<boolean | undefined>(undefined);
  const [dialog, setDialog] = useState<Opened | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const guide = useGuide();
  // The card is the guide's usual way in: fetch its code before the click.
  useEffect(() => preloadGdriveGuide(), []);
  // Docked, the open guide is right beside the card: the button says so and goes there.
  // As a sheet it covers the page, so the button is only seen while the guide is closed.
  const guideBeside =
    guide.open && guide.guideId === "google-drive" && guide.docked;
  const s = status.data;
  const problem = s?.connected
    ? connectionProblem(backup.data?.drive.error)
    : null;

  function open(next: Opened, button: HTMLElement) {
    opener.current = button;
    setDialog(next);
  }

  // Called more than once on Escape (the dialog's cancel, then its close): idempotent.
  function closeDialog(result: ConnectResult) {
    // Connected: Connect is gone, so focus goes to the heading whose badge now says so.
    focusAfterDialog.current = result === "connected" ? "heading" : "opener";
    setDialog(null);
    // A Reconnect leaves `connected` as it was, so the change is reported here too.
    if (result === "connected") onConnectionChange?.();
  }

  // A <dialog> removed from the page gives focus back to nobody: do it once it is gone.
  useEffect(() => {
    if (dialog || !focusAfterDialog.current) return;
    // The opener is gone when a poll already out at Cancel connected after all.
    const target =
      focusAfterDialog.current === "heading" || !opener.current?.isConnected
        ? headingRef.current
        : opener.current;
    focusAfterDialog.current = null;
    target?.focus();
  }, [dialog]);

  async function confirmDisconnect() {
    setDisconnectError(null);
    try {
      await disconnect.mutateAsync();
      focusAfterDisconnect.current = true;
      setConfirming(false);
      onConnectionChange?.();
      toast.push({ kind: "success", message: t("gdrive.card.disconnected") });
    } catch (err) {
      setDisconnectError(errorMessage(err, t));
    }
  }

  // `connected` turned over. A poll that was already out when the person chose Cancel can
  // still connect: Connect, which had focus again, is then gone, and focus would fall to
  // nowhere, so it goes to the heading whose badge now says Connected.
  useEffect(() => {
    const now = s?.connected;
    if (now === undefined) return;
    const before = wasConnected.current;
    wasConnected.current = now;
    if (before === undefined || before === now) return;
    onConnectionChange?.();
    if (
      now &&
      opener.current &&
      !opener.current.isConnected &&
      document.activeElement === document.body
    )
      headingRef.current?.focus();
  }, [s?.connected, onConnectionChange]);

  // Disconnect's button is gone once the status says so: Connect is the next step, or the
  // heading while Connect can't take focus (unsaved credentials).
  useEffect(() => {
    if (!focusAfterDisconnect.current || confirming || !s || s.connected)
      return;
    focusAfterDisconnect.current = false;
    (credentialsDirty || !s.configured
      ? headingRef
      : connectRef
    ).current?.focus();
  }, [s, confirming, credentialsDirty]);

  const hint = credentialsDirty
    ? t("gdrive.card.saveFirst")
    : s && !s.configured
      ? t("gdrive.card.notConfigured")
      : null;
  const hintText = hint && (
    <span id={hintId} className="text-xs text-text-muted">
      {hint}
    </span>
  );
  const describedBy = hint ? hintId : undefined;

  let badge: ReactNode = null;
  let body: ReactNode = null;
  let lane: ReactNode = null;
  if (status.isPending) {
    badge = <Skeleton className="h-5 w-24" />;
    body = (
      <>
        <Skeleton className="h-4 w-64 max-w-full" />
        <Skeleton className="h-4 w-64 max-w-full" />
      </>
    );
    lane = <Skeleton className="h-10 w-44 rounded-md" />;
  } else if (!s) {
    // The first read failed (a failed re-read keeps what was known). It appeared on its
    // own, not after a click: a status, not an alert.
    body = (
      <Alert tone="danger" role="status">
        {t("gdrive.card.loadError")}
      </Alert>
    );
  } else if (!s.connected) {
    badge = (
      <Badge tone="neutral">
        {t(
          s.configured
            ? "gdrive.card.badge.notConnected"
            : "gdrive.card.badge.notSetUp",
        )}
      </Badge>
    );
    body = (
      <p className="max-w-prose text-text-muted">
        {t("gdrive.card.notConnectedBody")}
      </p>
    );
    lane = (
      <>
        {hintText}
        {/* Keyed, like the connected lane's buttons: without keys React turns this very
            <button> into Disconnect when the state flips, and focus moves with it. */}
        <Button
          key="connect"
          ref={connectRef}
          variant="secondary"
          disabled={!s.configured || credentialsDirty}
          aria-describedby={describedBy}
          onClick={(e) =>
            open(
              { mode: "connect", folderName: DEFAULT_FOLDER },
              e.currentTarget,
            )
          }
        >
          {t("gdrive.card.connect")}
        </Button>
      </>
    );
  } else {
    badge = problem ? (
      <Badge tone="danger">{t("gdrive.card.badge.notWorking")}</Badge>
    ) : (
      <Badge
        tone="success"
        icon={
          <CheckCircle2
            aria-hidden="true"
            className="h-3.5 w-3.5 text-success"
          />
        }
      >
        {t("gdrive.card.badge.connected")}
      </Badge>
    );
    body = (
      <>
        <ConnectionDetails
          status={s}
          formatDate={(iso) =>
            new Intl.DateTimeFormat(displayLocale(i18n.language, locale), {
              day: "numeric",
              month: "long",
              year: "numeric",
            }).format(new Date(iso))
          }
        />
        {problem && (
          <Alert tone="danger" role="status">
            {t(`gdrive.card.problem.${problem}`)}
          </Alert>
        )}
      </>
    );
    lane = (
      <>
        {credentialsDirty && hintText}
        <Button
          key="disconnect"
          variant="danger-outline"
          onClick={() => setConfirming(true)}
        >
          {t("gdrive.card.disconnect")}
        </Button>
        {/* Rightmost in Connected and Not working alike: it is also the fix. */}
        <Button
          key="reconnect"
          variant="secondary"
          disabled={credentialsDirty}
          aria-describedby={credentialsDirty ? describedBy : undefined}
          onClick={(e) =>
            open(
              {
                mode: "reconnect",
                folderName: s.folder_name ?? DEFAULT_FOLDER,
                problem:
                  problem === "revoked" || problem === "folder_missing"
                    ? problem
                    : undefined,
              },
              e.currentTarget,
            )
          }
        >
          {t("gdrive.card.reconnect")}
        </Button>
      </>
    );
  }

  return (
    <div className="grid gap-x-8 gap-y-5 text-sm [@container(min-width:48rem)]:grid-cols-2">
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-text-muted">{t("gdrive.card.intro")}</p>
        <Button
          variant="secondary"
          className="self-start"
          // Where focus lands when the guide closes and whatever opened it is gone.
          data-guide-entry="google-drive"
          icon={<BookOpen aria-hidden="true" className="h-4 w-4" />}
          // Docked beside the card, the same button hides the guide again.
          aria-expanded={guideBeside}
          onClick={() =>
            guideBeside
              ? guide.closeGuide()
              : // Reopened, it is at the step it was closed on (the guide picks the first
                // time only): Go to the Client ID field closes the sheet mid-guide.
                guide.openGuide(
                  "google-drive",
                  guide.guideId === "google-drive" && guide.stepId
                    ? { step: guide.stepId }
                    : undefined,
                )
          }
        >
          {t(guideBeside ? "gdrive.guide.openActive" : "gdrive.guide.open")}
        </Button>
      </div>
      <div className="flex flex-col gap-3">
        {clientIdField}
        {clientSecretField}
        {actions}
      </div>
      {/* The setup steps in reading order: what it is, the client and Save, then this. */}
      <section
        aria-labelledby={headingId}
        aria-busy={status.isPending || undefined}
        className="grid gap-x-8 gap-y-3 border-t border-border pt-5 [@container(min-width:48rem)]:col-span-2 [@container(min-width:48rem)]:grid-cols-2"
      >
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              id={headingId}
              ref={headingRef}
              tabIndex={-1}
              className="text-sm font-semibold text-text"
            >
              {t("gdrive.card.connection")}
            </h3>
            {badge}
          </div>
          <div className="flex max-w-xl flex-col gap-3">{body}</div>
        </div>
        {lane && (
          <div className="flex flex-wrap items-center justify-end gap-2 [@container(min-width:48rem)]:self-end">
            {lane}
          </div>
        )}
      </section>
      {dialog && (
        <ConnectDialog
          mode={dialog.mode}
          folderName={dialog.folderName}
          problem={dialog.problem}
          onClose={closeDialog}
        />
      )}
      <ConfirmDialog
        open={confirming}
        title={t("gdrive.card.disconnectTitle")}
        body={t("gdrive.card.disconnectBody")}
        confirmLabel={t("gdrive.card.disconnectConfirm")}
        loading={disconnect.isPending}
        error={disconnectError}
        onConfirm={() => void confirmDisconnect()}
        onCancel={() => {
          setConfirming(false);
          setDisconnectError(null);
        }}
      />
    </div>
  );
}

/** Who is connected, where the backups go, and since when; a missing value's row is left out. */
function ConnectionDetails({
  status: s,
  formatDate,
}: {
  status: GdriveStatus;
  formatDate: (iso: string) => string;
}) {
  const { t } = useTranslation();
  const dt = "text-text-muted";
  const dd = "text-text [overflow-wrap:anywhere]";
  const link = s.folder_url && (
    <a
      href={s.folder_url}
      target="_blank"
      rel="noopener noreferrer"
      className="link inline-flex items-center gap-1"
    >
      {t("gdrive.card.openFolder")}
      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
      <span className="sr-only">{t("common.newTab")}</span>
    </a>
  );
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
      {s.email && (
        <>
          <dt className={dt}>{t("gdrive.card.account")}</dt>
          <dd className={dd}>{s.email}</dd>
        </>
      )}
      {(s.folder_name || link) && (
        <>
          <dt className={dt}>{t("gdrive.card.folderRow")}</dt>
          <dd className={dd}>
            {s.folder_name}
            {s.folder_name && link && " "}
            {link}
          </dd>
        </>
      )}
      {s.connected_at && (
        <>
          <dt className={dt}>{t("gdrive.card.connectedOn")}</dt>
          <dd className={dd}>{formatDate(s.connected_at)}</dd>
        </>
      )}
    </dl>
  );
}
