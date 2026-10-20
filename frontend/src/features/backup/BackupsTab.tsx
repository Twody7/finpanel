import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { DatabaseBackup } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button, Spinner } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, CardRow, SectionHeader } from "@/shared/ui/Card";
import { CopyValue } from "@/shared/ui/CopyValue";
import { Delayed } from "@/shared/ui/Delayed";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Stat } from "@/shared/ui/Stat";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatRelative } from "@/shared/format";
import { useNow } from "@/shared/useNow";
import { useLocale } from "@/features/household/useLocale";
import { useJobs, useRunJob } from "@/features/jobs/useJobs";
import { RESTART_COMMAND } from "@/features/restart/command";
import {
  BACKUP_JOB,
  backupKeys,
  backupStaleTitle,
  useBackupStatus,
  useDismissRestoreNotice,
  useSaveBackupSettings,
  type BackupSchedule,
  type BackupSettings,
  type BackupStatus,
} from "./useBackup";
import { DriveCard, keepText } from "./DriveCard";
import { FileName, Relative, When } from "./parts";
import { RestoreCard } from "./RestoreCard";
import { deviceTime, formatSize } from "./time";

// Each card sizes its insides by its own width: full width below 2xl, half beside its peer.
const SECTION = `${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size]`;
const STATS =
  "grid max-w-3xl grid-cols-1 gap-4 [@container(min-width:30rem)]:grid-cols-2";
const FIELDS =
  "grid grid-cols-1 items-start gap-4 [@container(min-width:42rem)]:grid-cols-[15rem_10rem_14rem]";
const NOTE = "max-w-prose text-sm text-text-muted";

const MINUTE_MS = 60_000;
const SECOND_MS = 1000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The form as typed: Keep stays a string so an empty or half-typed value can be shown. */
type Draft = { schedule: BackupSchedule; time: string; keep: string };

// An invalid stored Keep is served as null: the field starts empty rather than claiming a
// number the worker doesn't prune by.
const draftOf = (s: BackupStatus): Draft => ({
  schedule: s.schedule,
  time: s.time,
  keep: s.keep === null ? "" : String(s.keep),
});

const keepValid = (keep: string) =>
  /^\d+$/.test(keep) && Number(keep) >= 1 && Number(keep) <= 365;

/** At most one notice about the last run: a failure, then staleness, then a warning. */
function StateAlert({ status, now }: { status: BackupStatus; now: Date }) {
  const { t, i18n } = useTranslation();
  const run = status.last_run;
  // From the run, not `alert`: the server raises that only while a schedule is on, and a
  // Back up now that failed while Off must show too.
  if (run?.status === "failed") {
    const relative = run?.finished_at
      ? formatRelative(run.finished_at, i18n.language, now)
      : "";
    return (
      <Alert
        tone="danger"
        title={t("backup.latest.failedTitle", { relative }).trim()}
      >
        {/* The server already strips the exception's class; its text says what to fix. */}
        <p className="break-words">
          {run?.error ?? t("backup.latest.failedNoReason")}
        </p>
        <p className="mt-1">{t("backup.latest.failedNext")}</p>
      </Alert>
    );
  }
  if (status.alert === "stale") {
    return (
      <Alert
        tone="warning"
        title={backupStaleTitle(t, status, i18n.language, now)}
      >
        {t("notifications.backupStale.body")}
      </Alert>
    );
  }
  if (run?.status === "success" && run.warning) {
    return (
      <Alert tone="warning" title={t("backup.latest.warningTitle")}>
        <p className="break-words">{run.warning}</p>
      </Alert>
    );
  }
  return null;
}

/**
 * "Queued 4 seconds ago" / "Started 12 seconds ago" for the backup run under way, from the
 * jobs list (the status's `running` doesn't tell queued from started). Mounted only while
 * busy, so the jobs list is read only then.
 */
function Elapsed({ now }: { now: Date }) {
  const { t, i18n } = useTranslation();
  const jobs = useJobs();
  const run = jobs.data?.find((j) => j.name === BACKUP_JOB)?.active_run;
  if (!run) return null;
  const running = run.status === "running";
  const since = running ? (run.started_at ?? run.created_at) : run.created_at;
  if (Number.isNaN(Date.parse(since))) return null;
  return (
    <span className="text-xs text-text-muted tabular-nums">
      {t(running ? "jobs.active.running" : "jobs.active.queued", {
        when: formatRelative(since, i18n.language, now),
      })}
    </span>
  );
}

/** The run ended well here, but its own upload to Google Drive failed. */
function missedDrive(
  lastRun: NonNullable<BackupStatus["last_run"]>,
  drive: BackupStatus["drive"],
): boolean {
  return (
    drive.connected &&
    !!drive.error &&
    drive.error_during === "upload" &&
    !!drive.error_at &&
    !!lastRun.finished_at &&
    Date.parse(drive.error_at) === Date.parse(lastRun.finished_at)
  );
}

/**
 * What to say when a run starts or ends. A run Back up now started here ends with a toast;
 * one the schedule or Admin → Jobs started, or one that failed, is announced in the live
 * region (a failure's visible result is the danger Alert). Only a run whose end is in the
 * status counts: a refused POST ends "busy" with nothing new to report. A run that missed
 * Google Drive never ends on a green "Backup finished".
 */
function useRunFeedback(
  busy: boolean,
  lastRun: BackupStatus["last_run"],
  drive: BackupStatus["drive"],
  startedHere: { current: boolean },
): string {
  const { t } = useTranslation();
  const toast = useToast();
  const [message, setMessage] = useState("");
  const previous = useRef<{ busy: boolean; finished: string | null } | null>(
    null,
  );
  useEffect(() => {
    const before = previous.current;
    const finished = lastRun?.finished_at ?? null;
    // The first render is the page arriving, not news; and between transitions the
    // run we compare against stays the one from when the work began.
    if (before && busy === before.busy) return;
    previous.current = { busy, finished };
    if (!before) return;
    if (busy) {
      setMessage(t("backup.latest.announceStart"));
      return;
    }
    const mine = startedHere.current;
    startedHere.current = false;
    if (!lastRun || finished === before.finished) return;
    if (lastRun.status === "success" && missedDrive(lastRun, drive)) {
      const message = t("backup.latest.doneNotOnDrive");
      if (mine) toast.push({ kind: "info", message });
      else setMessage(message);
    } else if (lastRun.status === "success") {
      if (mine)
        toast.push({ kind: "success", message: t("backup.latest.done") });
      else setMessage(t("backup.latest.announceDone"));
    } else {
      setMessage(
        t("backup.latest.announceFailed", {
          reason: lastRun.error ?? t("backup.latest.noReason"),
        }),
      );
    }
  }, [busy, lastRun, drive, startedHere, t, toast]);
  return message;
}

type RunJob = ReturnType<typeof useRunJob>;

function LatestCard({
  status,
  runJob,
  holdHint,
}: {
  status: BackupStatus;
  runJob: RunJob;
  /** Why Back up now waits (an unsaved Keep, a paused worker), or null when it doesn't. */
  holdHint: string | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const hintId = useId();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const startedHere = useRef(false);
  // Set before the POST, in the click itself: two clicks in one tick both see `held` false.
  const inFlight = useRef(false);
  // The POST only queues the run: `running` carries "busy" from there until it has finished.
  const busy = runJob.isPending || status.running;
  // A run prunes by the saved Keeps, so it waits for an edited one to be saved.
  const held = busy || holdHint !== null;
  const now = useNow(busy ? SECOND_MS : MINUTE_MS);
  const announcement = useRunFeedback(
    busy,
    status.last_run,
    status.drive,
    startedHere,
  );
  const language = i18n.language;
  const last = status.last_success;
  const next = status.next_run_at;

  async function backUpNow() {
    // aria-disabled, not disabled, so focus stays here for the whole run: guard by hand.
    if (held || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startedHere.current = true;
    try {
      await runJob.mutateAsync(BACKUP_JOB);
    } catch (err) {
      startedHere.current = false;
      setError(errorMessage(err, t));
      return;
    } finally {
      inFlight.current = false;
    }
    // Busy until the status says the run is over, with no flicker back to idle while the
    // first read after the POST is on its way.
    qc.setQueryData<BackupStatus>(
      backupKeys.status,
      (s) => s && { ...s, running: true },
    );
    void qc.invalidateQueries({ queryKey: backupKeys.status });
  }

  return (
    <section aria-labelledby={headingId} className={SECTION}>
      <SectionHeader
        titleId={headingId}
        title={t("backup.latest.title")}
        description={t("backup.latest.description")}
      />
      <StateAlert status={status} now={now} />
      <dl className={STATS}>
        <Stat
          label={t("backup.latest.last")}
          value={
            last?.finished_at ? (
              <Relative>
                {formatRelative(last.finished_at, language, now)}
              </Relative>
            ) : (
              t("backup.latest.none")
            )
          }
          note={
            last?.finished_at ? (
              <>
                <When iso={last.finished_at} />
                {last.file && (
                  <span className="block">
                    <FileName name={last.file} />
                    {last.size !== null &&
                      ` · ${formatSize(last.size, locale)}`}
                  </span>
                )}
              </>
            ) : status.schedule !== "off" && next ? (
              t("backup.latest.noneNote", {
                relative: formatRelative(next, language, now),
              })
            ) : (
              t("backup.latest.noneNoteOff")
            )
          }
        />
        <Stat
          label={t("backup.latest.next")}
          value={
            next ? (
              <Relative>{formatRelative(next, language, now)}</Relative>
            ) : (
              t("backup.latest.nextOff")
            )
          }
          note={next ? <When iso={next} /> : t("backup.latest.nextOffNote")}
        />
      </dl>
      <p className="border-t border-border pt-4 text-sm text-text-muted">
        {t(
          status.drive.connected
            ? "backup.latest.offsiteDrive"
            : "backup.latest.offsite",
        )}
      </p>
      <div className="mt-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2 pt-2">
        {busy ? (
          <Elapsed now={now} />
        ) : (
          holdHint && (
            <span id={hintId} className="text-xs text-text-muted">
              {holdHint}
            </span>
          )
        )}
        <Button
          variant="secondary"
          icon={
            busy ? (
              <Spinner />
            ) : (
              <DatabaseBackup aria-hidden="true" className="h-4 w-4" />
            )
          }
          aria-busy={busy}
          aria-disabled={held}
          aria-describedby={!busy && holdHint ? hintId : undefined}
          onClick={() => void backUpNow()}
        >
          {busy ? t("backup.latest.busy") : t("backup.latest.now")}
        </Button>
      </div>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}

function ScheduleCard({
  status,
  draft,
  onChange,
}: {
  status: BackupStatus;
  draft: Draft;
  onChange: (draft: Draft) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const headingId = useId();
  const save = useSaveBackupSettings();
  const now = useNow(MINUTE_MS);
  const [error, setError] = useState<string | null>(null);
  const [keepLeft, setKeepLeft] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const saved = draftOf(status);
  // The number kept on Google Drive is the Drive card's to show and to fix.
  const invalid = status.invalid_settings.filter(
    (key) => key !== "backup.drive_keep",
  );
  const off = draft.schedule === "off";

  const keepOk = keepValid(draft.keep);
  // A wrong number says so at once; an empty field only once it has been left or submitted.
  const keepError =
    keepOk || (draft.keep === "" && !keepLeft && !attempted)
      ? undefined
      : t("backup.schedule.keepRange");
  // Off runs at no time, so a time left empty or half-typed doesn't hold Save back.
  const timeOk = off || HHMM.test(draft.time);
  const timeError = timeOk ? undefined : t("backup.schedule.timeRequired");

  const local = deviceTime(
    draft.schedule,
    draft.time,
    now,
    locale,
    i18n.language,
  );
  const timeHint = off
    ? t("backup.schedule.timeHintOff")
    : local?.day
      ? t("backup.schedule.timeHintWeekly", local)
      : local
        ? t("backup.schedule.timeHint", local)
        : undefined;

  // What differs from the stored values, plus every stored value the server found invalid:
  // saving the value shown is how those get fixed.
  const changes: BackupSettings = {};
  if (
    draft.schedule !== saved.schedule ||
    invalid.includes("backup.schedule")
  ) {
    changes["backup.schedule"] = draft.schedule;
  }
  // ...but it isn't written either: only a whole HH:MM ever is.
  if (
    HHMM.test(draft.time) &&
    (draft.time !== saved.time || invalid.includes("backup.time"))
  ) {
    changes["backup.time"] = draft.time;
  }
  if (draft.keep !== saved.keep || invalid.includes("backup.keep")) {
    changes["backup.keep"] = Number(draft.keep);
  }
  const blocked =
    Object.keys(changes).length === 0 || !keepOk || !timeOk || save.isPending;

  async function submit(e: FormEvent) {
    e.preventDefault();
    // aria-disabled, not disabled, so Save keeps focus once it has nothing left to do.
    if (blocked) {
      setAttempted(true);
      return;
    }
    setError(null);
    try {
      await save.mutateAsync(changes);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  const invalidLine = (key: BackupStatus["invalid_settings"][number]) => {
    if (key === "backup.schedule") {
      return t("backup.schedule.invalid.schedule", {
        value: t(`backup.schedule.${status.schedule}`),
      });
    }
    if (key === "backup.time") {
      return t("backup.schedule.invalid.time", { value: status.time });
    }
    return t("backup.schedule.invalid.keep");
  };

  return (
    <section aria-labelledby={headingId} className={SECTION}>
      <SectionHeader
        titleId={headingId}
        title={t("backup.schedule.title")}
        description={t("backup.schedule.description")}
      />
      {invalid.length > 0 && (
        <Alert tone="warning" title={t("backup.schedule.invalidTitle")}>
          <ul className="list-disc pl-4">
            {invalid.map((key) => (
              <li key={key}>{invalidLine(key)}</li>
            ))}
          </ul>
        </Alert>
      )}
      <form
        onSubmit={(e) => void submit(e)}
        noValidate
        className="flex flex-1 flex-col gap-4"
      >
        <div className={FIELDS}>
          <Select
            label={t("backup.schedule.label")}
            value={draft.schedule}
            options={[
              { value: "off", label: t("backup.schedule.off") },
              { value: "daily", label: t("backup.schedule.daily") },
              { value: "weekly", label: t("backup.schedule.weekly") },
            ]}
            onChange={(e) =>
              onChange({ ...draft, schedule: e.target.value as BackupSchedule })
            }
          />
          <Input
            type="time"
            label={t("backup.schedule.time")}
            value={draft.time}
            // Off makes no run at a time; Keep, below, still applies to Back up now.
            disabled={off}
            hint={timeHint}
            error={timeError}
            onChange={(e) => onChange({ ...draft, time: e.target.value })}
          />
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={365}
            step={1}
            label={t("backup.schedule.keep")}
            hint={t("backup.schedule.keepHint")}
            value={draft.keep}
            error={keepError}
            onChange={(e) => onChange({ ...draft, keep: e.target.value })}
            onBlur={() => setKeepLeft(true)}
          />
        </div>
        {off && <p className={NOTE}>{t("backup.schedule.offNote")}</p>}
        <p className={NOTE}>
          <Trans
            i18nKey="backup.schedule.rules"
            components={{
              code: <code className="font-mono text-[0.9em] text-text" />,
            }}
          />
        </p>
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
    </section>
  );
}

/**
 * The worker is parked after a restore until finpanel restarts with the restored key. Danger,
 * like the bell's critical entry for it: nothing runs again until the person acts.
 */
function PausedAlert() {
  const { t } = useTranslation();
  return (
    <Alert tone="danger" title={t("backup.paused.title")}>
      <div className="flex flex-col gap-2">
        <p className="max-w-prose">{t("backup.paused.step")}</p>
        <CopyValue
          value={RESTART_COMMAND}
          copyLabel={t("restarting.copyCommand")}
        />
        <p className="max-w-prose text-text-muted">
          {t("restarting.notDocker")}
        </p>
        <p className="max-w-prose">{t("restarting.required.paused")}</p>
      </div>
    </Alert>
  );
}

/**
 * Once after a restore, while Google Drive is connected: the restored data carries the old
 * machine's Drive access, so both would send to one folder and prune each other's backups.
 */
function RestoredAlert() {
  const { t } = useTranslation();
  const dismiss = useDismissRestoreNotice();
  const [error, setError] = useState<string | null>(null);

  async function onDismiss() {
    if (dismiss.isPending) return;
    setError(null);
    try {
      await dismiss.mutateAsync();
    } catch (err) {
      setError(errorMessage(err, t));
      return;
    }
    // The button that had focus is gone with the notice: the page takes it, not the body.
    document.getElementById("content")?.focus();
  }

  return (
    <Alert
      tone="info"
      role="status"
      title={t("backup.restored.title")}
      action={
        <Button
          variant="secondary"
          size="sm"
          aria-busy={dismiss.isPending}
          icon={dismiss.isPending ? <Spinner /> : undefined}
          onClick={() => void onDismiss()}
        >
          {t("common.dismiss")}
        </Button>
      }
    >
      <p className="max-w-prose">{t("restarting.oldMachine")}</p>
      {error && (
        <p role="alert" className="mt-2 max-w-prose text-danger">
          {error}
        </p>
      )}
    </Alert>
  );
}

/**
 * The cards share the drafts: Back up now waits while Keep, or the number kept on Google
 * Drive, has an unsaved edit.
 */
function Loaded({ status, runJob }: { status: BackupStatus; runJob: RunJob }) {
  const { t } = useTranslation();
  // Seeded once; later reads of the status only move what counts as saved.
  const [draft, setDraft] = useState(() => draftOf(status));
  const [driveKeep, setDriveKeep] = useState(() => keepText(status.drive.keep));
  const localUnsaved = draft.keep !== draftOf(status).keep;
  const driveKeepUnsaved =
    status.drive.connected && driveKeep !== keepText(status.drive.keep);
  const holdHint = status.paused
    ? t("backup.latest.pausedFirst")
    : localUnsaved
      ? t("backup.latest.saveKeepFirst")
      : driveKeepUnsaved
        ? t("backup.latest.saveDriveKeepFirst")
        : null;
  return (
    <div className="flex flex-col gap-6">
      {status.paused && <PausedAlert />}
      {status.restored_at && status.drive.connected && <RestoredAlert />}
      <CardRow from="2xl">
        <LatestCard status={status} runJob={runJob} holdHint={holdHint} />
        <ScheduleCard status={status} draft={draft} onChange={setDraft} />
      </CardRow>
      {/* The first row makes backups; this one sends them away and brings them back. */}
      <CardRow from="2xl">
        <DriveCard
          status={status}
          keep={driveKeep}
          onKeepChange={setDriveKeep}
        />
        <RestoreCard />
      </CardRow>
    </div>
  );
}

const HEADER_SKELETON = (
  <div className="flex flex-col gap-1.5">
    <Skeleton className="h-5 w-40" />
    <Skeleton className="h-4 w-80 max-w-full" />
  </div>
);

function LoadingCards() {
  const { t } = useTranslation();
  return (
    <div aria-busy="true">
      <span className="sr-only">{t("common.loading")}</span>
      <Delayed>
        <CardRow from="2xl">
          <div aria-hidden="true" className={SECTION}>
            {HEADER_SKELETON}
            <div className={STATS}>
              {[0, 1].map((i) => (
                <div key={i} className="flex flex-col gap-1.5">
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="h-8 w-32" />
                  <Skeleton className="h-3 w-64 max-w-full" />
                </div>
              ))}
            </div>
            <div className="border-t border-border pt-4">
              <Skeleton className="h-4 w-full" />
            </div>
            <Skeleton className="ml-auto mt-auto h-10 w-36" />
          </div>
          <div aria-hidden="true" className={SECTION}>
            {HEADER_SKELETON}
            <div className={FIELDS}>
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex flex-col gap-1.5">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-10" />
                </div>
              ))}
            </div>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="ml-auto mt-auto h-10 w-20" />
          </div>
        </CardRow>
        <CardRow from="2xl" className="mt-6">
          <div aria-hidden="true" className={SECTION}>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-5 w-24" />
              </div>
              <Skeleton className="h-4 w-80 max-w-full" />
            </div>
            <div className="grid grid-cols-1 gap-x-8 gap-y-5 [@container(min-width:48rem)]:grid-cols-2">
              <div className="flex flex-col gap-4">
                <div className={STATS}>
                  {[0, 1].map((i) => (
                    <div key={i} className="flex flex-col gap-1.5">
                      <Skeleton className="h-4 w-36" />
                      <Skeleton className="h-8 w-32" />
                      <Skeleton className="h-3 w-64 max-w-full" />
                    </div>
                  ))}
                </div>
                <Skeleton className="h-4 w-64 max-w-full" />
              </div>
              <div className="flex flex-col gap-1.5">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-10 w-full max-w-xs" />
                <Skeleton className="ml-auto mt-auto h-10 w-20" />
              </div>
            </div>
          </div>
          {/* Restore from a backup: a title, two lines, its button bottom right. */}
          <div aria-hidden="true" className={SECTION}>
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-full max-w-prose" />
            <Skeleton className="h-4 w-2/3 max-w-prose" />
            <Skeleton className="ml-auto mt-auto h-10 w-52" />
          </div>
        </CardRow>
      </Delayed>
    </div>
  );
}

/** Admin → Backups: how the last backup went, Back up now, and the automatic schedule. */
export function BackupsTab() {
  const { t } = useTranslation();
  const status = useBackupStatus();
  // Owned here, beside the status, so the render that sees the POST end also sees the
  // `running: true` written just after it. In the card, the mutation's update would render
  // it with the parent's older status, and the button would flicker back to idle.
  const runJob = useRunJob();
  const loadError = status.isError && (
    <Alert
      tone="danger"
      role="alert"
      title={t("backup.loadError")}
      action={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void status.refetch()}
        >
          {t("backup.retry")}
        </Button>
      }
    >
      {errorMessage(status.error, t)}
    </Alert>
  );
  // A failed background read keeps the cards (and an unsaved draft) on screen, under the
  // error: the figures, and a run's spinner, are as of the last read that worked.
  if (status.data) {
    return (
      <div className="flex flex-col gap-6">
        {loadError}
        <Loaded status={status.data} runJob={runJob} />
      </div>
    );
  }
  return loadError || <LoadingCards />;
}
