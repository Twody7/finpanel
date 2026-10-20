import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { CheckCircle2, ExternalLink } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button, Spinner, buttonClass } from "@/shared/ui/Button";
import { CARD, CARD_PADDING } from "@/shared/ui/Card";
import { Input } from "@/shared/ui/Input";
import { Stat } from "@/shared/ui/Stat";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatRelative } from "@/shared/format";
import { useNow } from "@/shared/useNow";
import {
  driveProblemKey,
  fixedInIntegrations,
  type DriveProblem,
} from "@/features/gdrive/messages";
import { useSaveBackupSettings, type BackupStatus } from "./useBackup";
import { FileName, Relative, When } from "./parts";

// The Backups tab's card: a container, so its lanes split by the card's own width.
const SECTION = `${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size]`;
const LANES =
  "grid grid-cols-1 gap-x-8 gap-y-5 [@container(min-width:48rem)]:grid-cols-2";
// Sized by the lane, not the card: beside the keep form the stats need their own room.
const STATUS_LANE = "flex min-w-0 flex-col gap-4 [container-type:inline-size]";
const STATS =
  "grid grid-cols-1 gap-4 [@container(min-width:28rem)]:grid-cols-2";
const MINUTE_MS = 60_000;
const INTEGRATIONS = "/admin/integrations";

type Drive = BackupStatus["drive"];

/** The keep draft as typed: an invalid stored value (served as null) starts empty. */
export const keepText = (keep: number | null) =>
  keep === null ? "" : String(keep);
const keepValid = (v: string) =>
  /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 30;

type DriveState = "off" | "connected" | "retrying" | "notWorking" | "notSent";

/** The card's state at a glance (the badge); the Alert and the stats say it in full. */
function driveState(d: Drive): DriveState {
  if (!d.connected) return "off";
  const e = d.error;
  if (!e) return "connected";
  if (fixedInIntegrations(e)) return "notWorking";
  // The backup arrived; only deleting old ones failed.
  if (d.error_during === "cleanup") return "connected";
  if (e === "unreachable" && d.retry_at) return "retrying";
  if (e === "quota_full") return "notWorking";
  return "notSent";
}

function DriveBadge({ state }: { state: DriveState }) {
  const { t } = useTranslation();
  if (state === "off")
    return <Badge tone="neutral">{t("gdrive.card.badge.notConnected")}</Badge>;
  if (state === "notWorking")
    return <Badge tone="danger">{t("gdrive.card.badge.notWorking")}</Badge>;
  if (state === "retrying")
    return <Badge tone="warning">{t("backup.drive.badge.retrying")}</Badge>;
  if (state === "notSent")
    return <Badge tone="warning">{t("backup.drive.badge.notSent")}</Badge>;
  return (
    <Badge
      tone="success"
      icon={
        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 text-success" />
      }
    >
      {t("gdrive.card.badge.connected")}
    </Badge>
  );
}

// Stands in for `{{when}}` so the sentence can be split around the ticking phrase.
const WHEN_SLOT = "\u0000";

/** The problem's sentence: what went wrong, then what happens next or what to do. */
function ProblemText({
  t,
  d,
  problem,
  language,
  now,
}: {
  t: TFunction;
  d: Drive;
  problem: DriveProblem;
  language: string;
  now: Date;
}) {
  if (d.error_during === "cleanup" && !fixedInIntegrations(problem))
    return t("backup.drive.cleanupFailed");
  if (problem !== "unreachable") return t(driveProblemKey(problem));
  if (!d.retry_at) return t("gdrive.problem.unreachableNext");
  // Never "tries again 3 minutes ago": once the time has come, it is trying now.
  if (new Date(d.retry_at).getTime() <= now.getTime())
    return t("gdrive.problem.unreachableNow");
  const [before, after = ""] = t("gdrive.problem.unreachable", {
    when: WHEN_SLOT,
  }).split(WHEN_SLOT);
  return (
    <>
      {before}
      {/* "in 9 minutes", "in 8 minutes"…: updated in place, not announced each minute. The
          Alert's live region still speaks when the state, and so the sentence, changes. */}
      <span aria-live="off">{formatRelative(d.retry_at, language, now)}</span>
      {after}
    </>
  );
}

/** "Go to Integrations": a link (it navigates) that looks like a real button. */
function ToIntegrations({ size }: { size?: "sm" }) {
  const { t } = useTranslation();
  return (
    <AppLink to={INTEGRATIONS} className={buttonClass("secondary", size)}>
      {t("backup.drive.goToIntegrations")}
    </AppLink>
  );
}

function ProblemAlert({
  d,
  problem,
  now,
}: {
  d: Drive;
  problem: DriveProblem;
  now: Date;
}) {
  const { t, i18n } = useTranslation();
  const connection = fixedInIntegrations(problem);
  // Danger only where the person must act before Drive works again.
  const danger =
    connection || (problem === "quota_full" && d.error_during !== "cleanup");
  return (
    // It appears on its own (a run ended), never in reply to a click here.
    <Alert
      tone={danger ? "danger" : "warning"}
      role="status"
      action={connection ? <ToIntegrations size="sm" /> : undefined}
    >
      <ProblemText
        t={t}
        d={d}
        problem={problem}
        language={i18n.language}
        now={now}
      />
    </Alert>
  );
}

function FolderLine({ d }: { d: Drive }) {
  const { t } = useTranslation();
  if (!d.folder_name && !d.folder_url) return null;
  return (
    <p className="text-sm text-text-muted [overflow-wrap:anywhere]">
      {t("backup.drive.folder")}{" "}
      {d.folder_name && <span className="text-text">{d.folder_name}</span>}
      {d.folder_name && d.folder_url && " · "}
      {d.folder_url && (
        <a
          href={d.folder_url}
          target="_blank"
          rel="noopener noreferrer"
          className="link inline-flex items-center gap-1"
        >
          {t("gdrive.card.openFolder")}
          <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
          <span className="sr-only">{t("common.newTab")}</span>
        </a>
      )}
    </p>
  );
}

function DriveStats({ d, now }: { d: Drive; now: Date }) {
  const { t, i18n } = useTranslation();
  const unknown = d.count === null;
  let lastNote: ReactNode;
  if (d.last_uploaded_at) {
    lastNote = (
      <>
        <When iso={d.last_uploaded_at} />
        {d.last_file && (
          <span className="block">
            <FileName name={d.last_file} />
          </span>
        )}
      </>
    );
  } else if (!d.error) {
    // With a problem up, the next backup may not get there either: no promise then.
    lastNote = t("backup.drive.lastNone");
  }
  return (
    <dl className={STATS}>
      <Stat
        label={t("backup.drive.last")}
        value={
          d.last_uploaded_at ? (
            <Relative>
              {formatRelative(d.last_uploaded_at, i18n.language, now)}
            </Relative>
          ) : (
            t("backup.latest.none")
          )
        }
        note={lastNote}
      />
      <Stat
        label={t("backup.drive.count")}
        value={unknown ? t("backup.drive.countUnknown") : String(d.count)}
        note={
          unknown
            ? t("backup.drive.countUnknownNote")
            : // No note while the stored keep is invalid: the Alert by the field says why.
              d.keep === null
              ? undefined
              : t("backup.drive.countNote", { count: d.keep })
        }
      />
    </dl>
  );
}

function KeepForm({
  status,
  keep,
  onKeepChange,
}: {
  status: BackupStatus;
  keep: string;
  onKeepChange: (keep: string) => void;
}) {
  const { t } = useTranslation();
  const save = useSaveBackupSettings();
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stale = status.invalid_settings.includes("backup.drive_keep");
  const valid = keepValid(keep);
  // A stored value the worker can't use counts as a change: saving one fixes it.
  const changed = keep !== keepText(status.drive.keep) || stale;
  const blocked = !valid || !changed || save.isPending;
  // Errors on leaving the field or on a submit attempt; from then on they follow the typing.
  const keepError = shown && !valid ? t("backup.drive.keepRange") : undefined;

  async function submit(e: FormEvent) {
    e.preventDefault();
    // aria-disabled, not disabled, so Save keeps focus once it has nothing left to do.
    if (blocked) {
      setShown(true);
      return;
    }
    setError(null);
    try {
      await save.mutateAsync({ "backup.drive_keep": Number(keep) });
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-3"
    >
      {stale && <Alert tone="warning">{t("backup.drive.invalid")}</Alert>}
      <div className="w-full max-w-xs">
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={30}
          step={1}
          label={t("backup.drive.keep")}
          hint={t("backup.drive.keepHint")}
          value={keep}
          error={keepError}
          onChange={(e) => onKeepChange(e.target.value)}
          onBlur={() => setShown(true)}
        />
      </div>
      <div className="mt-auto flex justify-end pt-2">
        <Button
          type="submit"
          aria-disabled={blocked}
          aria-busy={save.isPending}
          icon={save.isPending ? <Spinner /> : undefined}
        >
          {t("common.save")}
        </Button>
      </div>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
    </form>
  );
}

/**
 * Admin → Backups: the copies on Google Drive (the last one, how many are there, the folder)
 * and how many to keep there. The keep draft is the tab's, so Back up now can wait for it.
 */
export function DriveCard({
  status,
  keep,
  onKeepChange,
}: {
  status: BackupStatus;
  keep: string;
  onKeepChange: (keep: string) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const now = useNow(MINUTE_MS);
  const d = status.drive;
  const state = driveState(d);

  return (
    <section aria-labelledby={headingId} className={SECTION}>
      {/* By hand, not SectionHeader: the badge sits beside the heading, outside its name. */}
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 id={headingId} className="text-base font-semibold text-text">
            {t("backup.drive.title")}
          </h2>
          <DriveBadge state={state} />
        </div>
        <p className="text-sm text-text-muted">
          {t(
            d.connected
              ? "backup.drive.description"
              : "backup.drive.descriptionOff",
          )}
        </p>
      </div>
      {!d.connected ? (
        <>
          <p className="max-w-prose text-sm text-text-muted">
            {t("backup.drive.notConnected")}
          </p>
          <div className="mt-auto flex justify-end">
            <ToIntegrations />
          </div>
        </>
      ) : (
        <>
          {d.error && <ProblemAlert d={d} problem={d.error} now={now} />}
          <div className={LANES}>
            <div className={STATUS_LANE}>
              <DriveStats d={d} now={now} />
              <FolderLine d={d} />
            </div>
            <KeepForm status={status} keep={keep} onKeepChange={onKeepChange} />
          </div>
        </>
      )}
    </section>
  );
}
