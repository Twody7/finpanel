import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { History, Play } from "lucide-react";
import { Table } from "@/shared/ui/Table";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader, CardRow } from "@/shared/ui/Card";
import { Dialog } from "@/shared/ui/Dialog";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatDate, formatDuration } from "@/shared/format";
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

/**
 * Turns a scheduler trigger into a sentence. The shapes come straight from APScheduler's
 * descriptors: `{trigger: "interval", hours: 1}` and `{trigger: "cron", hour: 3, minute: 0}`.
 */
function triggerLabel(t: TFunction, trigger: unknown): string {
  if (!trigger || typeof trigger !== "object") return t("common.notAvailable");
  const spec = trigger as Record<string, unknown>;
  const num = (k: string) =>
    typeof spec[k] === "number" ? (spec[k] as number) : undefined;
  if (spec.trigger === "interval") {
    for (const unit of ["days", "hours", "minutes", "seconds"] as const) {
      const value = num(unit);
      if (value) return t(`jobs.every.${unit}`, { count: value });
    }
  }
  if (spec.trigger === "cron") {
    const hour = num("hour");
    if (hour !== undefined) {
      const minute = num("minute") ?? 0;
      return t("jobs.dailyAt", {
        time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      });
    }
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

/** How long after a manual run the jobs table polls quickly (see useJobs). */
const BOOST_MS = 30_000;

export function JobsTab() {
  const { t } = useTranslation();
  const toast = useToast();
  const [fastUntil, setFastUntil] = useState(0);
  const jobs = useJobs(fastUntil);
  const runJob = useRunJob();
  const [openJob, setOpenJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();

  async function run(name: string) {
    setError(null);
    try {
      await runJob.mutateAsync(name);
      // "Run now" only enqueues; say so, because nothing on screen changes for a few seconds.
      toast.push({ kind: "success", message: t("jobs.queued") });
      setFastUntil(Date.now() + BOOST_MS);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    // The governing rule is a grid of cards, even when there is only one: AuditTab keeps the
    // same grid wrapper around its cards, so the rule is applied one way across the tabs.
    <CardRow>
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
                    {triggerLabel(t, j.trigger)}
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
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Play aria-hidden="true" className="h-4 w-4" />}
                      loading={runJob.isPending && runJob.variables === j.name}
                      onClick={() => void run(j.name)}
                    >
                      {t("jobs.runNow")}
                    </Button>
                    <Button
                      variant="ghost"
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
    </CardRow>
  );
}
