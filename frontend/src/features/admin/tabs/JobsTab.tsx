import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { History, Hourglass, Loader2, Play } from "lucide-react";
import { Table } from "@/shared/ui/Table";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader, CardRow } from "@/shared/ui/Card";
import { Dialog } from "@/shared/ui/Dialog";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { errorMessage } from "@/shared/api/errorMessage";
import {
  DATE_TIME,
  formatDate,
  formatDuration,
  formatRelative,
} from "@/shared/format";
import { useNow } from "@/shared/useNow";
import { useLocale } from "@/features/household/useLocale";
import {
  useJobRuns,
  useJobs,
  useRunJob,
  type Job,
  type JobRun,
} from "@/features/jobs/useJobs";

type Tone = "neutral" | "success" | "danger" | "info";

// Queued and running are progress, not trouble: info, not the warning tone, which the kit
// keeps for degraded-but-working.
function statusTone(status: string): Tone {
  if (status === "success") return "success";
  if (status === "failed" || status === "error") return "danger";
  if (status === "running" || status === "queued") return "info";
  return "neutral";
}

function statusLabel(t: TFunction, status: string): string {
  return t(`jobs.status.${status}`, { defaultValue: status });
}

// Settings-driven jobs whose "off" means "nothing to do yet", not "switched off".
const OFF_LABEL: Partial<Record<string, string>> = {
  "backup.drive_retry": "jobs.offUntilNeeded",
  // Queued by adding a listing, never on a schedule (Ruling 43).
  "investments.logos": "jobs.whenListingAdded",
};

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type Weekday = (typeof WEEKDAYS)[number];
const isWeekday = (v: unknown): v is Weekday => WEEKDAYS.includes(v as Weekday);

/**
 * Turns a scheduler trigger into a sentence. The shapes come straight from APScheduler's
 * descriptors - `{trigger: "interval", hours: 1}`, `{trigger: "cron", hour: 3, minute: 0}`
 * (or a minute alone, every hour),
 * optionally with one `day_of_week` or one day of the month (`day`), and `{trigger: "date", run_date}` for a one-off run - plus
 * `{trigger: "off"}` for a settings-driven job that is switched off (or, per `OFF_LABEL`, has
 * nothing to do yet). Scheduler times are UTC, and say so. Anything else (a day range such as
 * "mon-fri", say) is shown as it is rather than guessed at. `locale` is the household's
 * (typography).
 */
function triggerLabel(
  t: TFunction,
  trigger: unknown,
  locale: string,
  jobName: string,
): string {
  if (!trigger || typeof trigger !== "object") return t("common.notAvailable");
  const spec = trigger as Record<string, unknown>;
  const num = (k: string) =>
    typeof spec[k] === "number" ? (spec[k] as number) : undefined;
  if (spec.trigger === "off") return t(OFF_LABEL[jobName] ?? "jobs.off");
  if (spec.trigger === "interval") {
    for (const unit of ["days", "hours", "minutes", "seconds"] as const) {
      const value = num(unit);
      if (value) return t(`jobs.every.${unit}`, { count: value });
    }
  }
  if (spec.trigger === "cron") {
    const hour = num("hour");
    const onlyMinute = Object.keys(spec).every((k) =>
      ["trigger", "minute"].includes(k),
    );
    if (hour === undefined && onlyMinute && num("minute") !== undefined) {
      return t("jobs.hourlyAt", {
        minute: String(num("minute")).padStart(2, "0"),
      });
    }
    if (hour !== undefined) {
      const minute = num("minute") ?? 0;
      const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      const dayOfMonth = num("day");
      if (spec.day === undefined && spec.day_of_week === undefined) {
        return t("jobs.dailyAt", { time });
      }
      if (dayOfMonth !== undefined && spec.day_of_week === undefined) {
        return t("jobs.monthlyAt", { day: dayOfMonth, time });
      }
      if (isWeekday(spec.day_of_week)) {
        return t("jobs.weeklyAt", {
          day: t(`jobs.weekdays.${spec.day_of_week}`),
          time,
        });
      }
    }
  }
  // A one-off run (the Google Drive retry), in UTC like every scheduler time.
  if (
    spec.trigger === "date" &&
    typeof spec.run_date === "string" &&
    !Number.isNaN(Date.parse(spec.run_date))
  ) {
    return t("jobs.onceAt", {
      when: formatDate(spec.run_date, locale, {
        ...DATE_TIME,
        timeZone: "UTC",
      }),
    });
  }
  return JSON.stringify(trigger);
}

function LastRunBadge({ run }: { run: JobRun | null }) {
  const { t } = useTranslation();
  const locale = useLocale();
  if (!run) return <span className="text-text-muted">{t("jobs.never")}</span>;
  return (
    // The status in words on the badge; when, quieter beside it.
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge tone={statusTone(run.status)}>{statusLabel(t, run.status)}</Badge>
      {run.finished_at && (
        <span className="whitespace-nowrap text-xs text-text-muted tabular-nums">
          {formatDate(run.finished_at, locale)}
        </span>
      )}
    </span>
  );
}

function JobRunsDialog({
  job,
  onClose,
}: {
  job: Job | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const runs = useJobRuns(job?.name ?? "");
  const list = runs.data ?? [];

  return (
    <Dialog
      open={!!job}
      onClose={onClose}
      // One width whether or not a run's details are open.
      size="md"
      // The dotted job name is an identifier; the description is what the job does.
      title={job?.description ?? ""}
    >
      {/* The identifier still matters when reading logs, so it stays, quietly. */}
      {job && (
        <p className="-mt-3 font-mono text-xs text-text-muted">{job.name}</p>
      )}
      {runs.isPending && job ? (
        <TableSkeleton rows={3} />
      ) : list.length === 0 ? (
        <p className="text-sm text-text-muted">{t("jobs.noRuns")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border border-y border-border">
          {list.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Badge tone={statusTone(r.status)}>
                  {statusLabel(t, r.status)}
                </Badge>
                <span className="text-xs text-text-muted tabular-nums">
                  {r.started_at
                    ? formatDate(r.started_at, locale)
                    : t("common.notAvailable")}
                </span>
                <span className="ml-auto text-xs text-text-muted tabular-nums">
                  {r.started_at && r.finished_at
                    ? formatDuration(
                        new Date(r.finished_at).getTime() -
                          new Date(r.started_at).getTime(),
                      )
                    : t("common.notAvailable")}
                </span>
              </div>
              {r.error && (
                <Alert tone="danger">
                  <span className="break-words font-mono text-xs">
                    {r.error}
                  </span>
                </Alert>
              )}
              {/* The raw payload is for debugging, so it stays folded away. */}
              <details>
                <summary className="w-fit cursor-pointer rounded-sm text-xs text-text-muted hover:text-text">
                  {t("jobs.details")}
                </summary>
                {/* Body-colour text: muted text on the subtle fill falls short of AA. */}
                <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface-subtle p-3 font-mono text-xs text-text">
                  {JSON.stringify(r.metadata, null, 2)}
                </pre>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/**
 * The runs queued or under way, one line each, so a run started here can be followed to
 * its end. Absent when nothing is active: the jobs table below says what last happened.
 */
function ActiveRuns({ jobs }: { jobs: Job[] }) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const active = jobs.filter((j) => j.active_run);
  // Every second while something runs, for "started 12 seconds ago".
  const now = useNow(active.length > 0 ? 1000 : null);
  if (active.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-3 xl:col-span-2`}
    >
      <SectionHeader titleId={headingId} title={t("jobs.active.title")} />
      <ul className="flex flex-col divide-y divide-border">
        {active.map((j) => {
          const r = j.active_run!;
          const running = r.status === "running";
          const since = running ? (r.started_at ?? r.created_at) : r.created_at;
          return (
            <li
              key={r.id}
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              {/* The badge says it in words; the icon only shows it moving. */}
              {running ? (
                <Loader2
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 animate-spin text-primary"
                />
              ) : (
                <Hourglass
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-text-muted"
                />
              )}
              <span className="min-w-0 flex-1 font-medium text-text">
                {j.description}
              </span>
              <Badge tone={statusTone(r.status)}>
                {statusLabel(t, r.status)}
              </Badge>
              {!Number.isNaN(Date.parse(since)) && (
                <span className="whitespace-nowrap text-xs text-text-muted tabular-nums">
                  {t(running ? "jobs.active.running" : "jobs.active.queued", {
                    when: formatRelative(since, i18n.language, now),
                  })}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Says what changed, for assistive tech: a run queued, started, finished. The card above
 * comes and goes, so it cannot be the live region itself; this one is always there.
 */
function useRunAnnouncement(jobs: Job[] | undefined): string {
  const { t } = useTranslation();
  const previous = useRef<Map<string, string> | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!jobs) return;
    const current = new Map(
      jobs.flatMap((j) =>
        j.active_run ? [[j.name, j.active_run.status]] : [],
      ) as [string, string][],
    );
    const before = previous.current;
    previous.current = current;
    // The first load is the page arriving, not news.
    if (!before) return;
    const lines = jobs.flatMap((j) => {
      const was = before.get(j.name);
      const is = current.get(j.name);
      if (was === is) return [];
      const job = j.description;
      if (is === "running") return [t("jobs.active.started", { job })];
      if (is === "queued") return [t("jobs.active.waiting", { job })];
      const status = j.last_run ? statusLabel(t, j.last_run.status) : "";
      return [t("jobs.active.finished", { job, status })];
    });
    if (lines.length > 0) setMessage(lines.join(" "));
  }, [jobs, t]);
  return message;
}

export function JobsTab() {
  const { t } = useTranslation();
  const locale = useLocale();
  const jobs = useJobs();
  const runJob = useRunJob();
  const [openJob, setOpenJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const announcement = useRunAnnouncement(jobs.data);

  async function run(name: string) {
    setError(null);
    try {
      // "Run now" only enqueues; the run appears under Running now straight away.
      await runJob.mutateAsync(name);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    // The governing rule is a grid of cards, even when there is only one: AuditTab keeps the
    // same grid wrapper around its cards, so the rule is applied one way across the tabs.
    <CardRow>
      {/* Out of the grid's flow (sr-only is absolute), so it takes no cell and no gap. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {/* Consistency, not density: the table already uses the full width correctly, and the
          whitespace below it on a short jobs list is not a defect to fill with invented data
          (JobOut has no next_run). */}
      <section
        aria-labelledby={headingId}
        className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 xl:col-span-2`}
      >
        <SectionHeader
          titleId={headingId}
          title={t("jobs.title")}
          description={t("jobs.intro")}
        />
        {/* Pulled out to the card's padding so the first column lines up with the title. */}
        <div className="-mx-3">
          <Table<Job>
            label={t("jobs.title")}
            rowKey={(j) => j.name}
            columns={[
              {
                key: "name",
                header: t("jobs.name"),
                // What the job does leads; its dotted identifier is for logs, so it is
                // smaller and monospaced underneath.
                render: (j) => (
                  <span className="flex min-w-[12rem] flex-col gap-0.5">
                    <span className="font-medium text-text">
                      {j.description}
                    </span>
                    <span className="font-mono text-xs text-text-muted">
                      {j.name}
                    </span>
                  </span>
                ),
              },
              {
                key: "trigger",
                header: t("jobs.trigger"),
                render: (j) => (
                  <span className="whitespace-nowrap text-text-muted">
                    {triggerLabel(t, j.trigger, locale, j.name)}
                  </span>
                ),
              },
              {
                key: "lastRun",
                header: t("jobs.lastRun"),
                render: (j) => <LastRunBadge run={j.last_run} />,
              },
              {
                key: "actions",
                header: "",
                render: (j) => (
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Play aria-hidden="true" className="h-4 w-4" />}
                      loading={runJob.isPending && runJob.variables === j.name}
                      // One run at a time: a second press would only queue a duplicate.
                      disabled={!!j.active_run}
                      onClick={() => void run(j.name)}
                    >
                      {t("jobs.runNow")}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<History aria-hidden="true" className="h-4 w-4" />}
                      onClick={() => setOpenJob(j)}
                    >
                      {t("jobs.history")}
                    </Button>
                  </div>
                ),
              },
            ]}
            rows={jobs.data ?? []}
            loading={jobs.isPending}
            empty={t("jobs.empty")}
          />
        </div>
        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}
        <JobRunsDialog job={openJob} onClose={() => setOpenJob(null)} />
      </section>
      {/* Below the table, not above it: appearing above would push the rows down under the
          pointer that just pressed Run now, and a second click would land on another job. */}
      <ActiveRuns jobs={jobs.data ?? []} />
    </CardRow>
  );
}
