import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Table } from "@/shared/ui/Table";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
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

type Tone = "neutral" | "positive" | "negative" | "warning";

function statusTone(status: string): Tone {
  if (status === "success") return "positive";
  if (status === "failed" || status === "error") return "negative";
  if (status === "running" || status === "queued") return "warning";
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
    <Badge tone={statusTone(run.status)}>
      {statusLabel(t, run.status)}
      {run.finished_at && ` · ${formatDate(run.finished_at, locale)}`}
    </Badge>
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

  return (
    <Dialog
      open={!!job}
      onClose={onClose}
      // The dotted job name is an identifier; the description is what the job does.
      title={job?.description ?? ""}
    >
      <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto">
        {(runs.data ?? []).map((r) => (
          <li key={r.id} className="rounded bg-surface-muted p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <Badge tone={statusTone(r.status)}>
                {statusLabel(t, r.status)}
              </Badge>
              <span className="text-text-muted">
                {r.started_at
                  ? formatDate(r.started_at, locale)
                  : t("common.notAvailable")}
              </span>
              <span className="text-text-muted">
                {r.started_at && r.finished_at
                  ? formatDuration(
                      new Date(r.finished_at).getTime() -
                        new Date(r.started_at).getTime(),
                    )
                  : t("common.notAvailable")}
              </span>
            </div>
            {r.error && <p className="mt-1 text-negative">{r.error}</p>}
            {/* The raw payload is for debugging, so it stays folded away. */}
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-text-muted">
                {t("jobs.details")}
              </summary>
              <pre className="mt-1 overflow-x-auto text-xs text-text-muted">
                {JSON.stringify(r.metadata, null, 2)}
              </pre>
            </details>
          </li>
        ))}
      </ul>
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
    // The governing rule is a grid of cards, even when there is only one: AuditTab kept the
    // grid wrapper around its two xl:col-span-2 cards, and this tab had dropped it, which
    // meant the same rule was applied two different ways in the same batch.
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      {/* Consistency, not density: the table already uses the full width correctly, and the
          whitespace below it on a short jobs list is not a defect to fill with invented data
          (JobOut has no next_run). One change only - the same card chrome every other tab uses. */}
      <div className="rounded-lg bg-surface-muted p-4 xl:col-span-2">
        <h3 className="mb-1 text-sm font-semibold">{t("jobs.title")}</h3>
        <p className="mb-3 max-w-prose text-sm text-text-muted">
          {t("jobs.intro")}
        </p>
        <Table<Job>
          columns={[
            { key: "name", header: t("jobs.name"), render: (j) => j.name },
            {
              key: "description",
              header: t("jobs.description"),
              render: (j) => j.description,
            },
            {
              key: "trigger",
              header: t("jobs.trigger"),
              render: (j) => triggerLabel(t, j.trigger),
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
                    variant="ghost"
                    loading={runJob.isPending && runJob.variables === j.name}
                    onClick={() => void run(j.name)}
                  >
                    {t("jobs.runNow")}
                  </Button>
                  <Button variant="ghost" onClick={() => setOpenJob(j)}>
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
        {error && (
          <p role="alert" className="mt-2 text-sm text-negative">
            {error}
          </p>
        )}
        <JobRunsDialog job={openJob} onClose={() => setOpenJob(null)} />
      </div>
    </div>
  );
}
