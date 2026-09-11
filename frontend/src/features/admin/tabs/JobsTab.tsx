import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Table } from "@/shared/ui/Table";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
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

function LastRunBadge({ run }: { run: JobRun | null }) {
  const { t } = useTranslation();
  if (!run) return <span className="text-text-muted">{t("jobs.never")}</span>;
  return (
    <Badge tone={statusTone(run.status)}>
      {statusLabel(t, run.status)}
      {run.finished_at && ` · ${new Date(run.finished_at).toLocaleString()}`}
    </Badge>
  );
}

function JobRunsDialog({
  name,
  onClose,
}: {
  name: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const runs = useJobRuns(name ?? "");

  return (
    <Dialog open={!!name} onClose={onClose} title={name ?? ""}>
      <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto">
        {(runs.data ?? []).map((r) => (
          <li key={r.id} className="rounded bg-surface-muted p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <Badge tone={statusTone(r.status)}>
                {statusLabel(t, r.status)}
              </Badge>
              <span className="text-text-muted">
                {r.started_at && r.finished_at
                  ? t("jobs.durationMs", {
                      ms:
                        new Date(r.finished_at).getTime() -
                        new Date(r.started_at).getTime(),
                    })
                  : "—"}
              </span>
            </div>
            {r.error && <p className="mt-1 text-negative">{r.error}</p>}
            <pre className="mt-1 overflow-x-auto text-xs text-text-muted">
              {JSON.stringify(r.metadata, null, 2)}
            </pre>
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
  const [openJob, setOpenJob] = useState<string | null>(null);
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
    <div className="flex flex-col gap-4">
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
            render: (j) => JSON.stringify(j.trigger),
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
                <Button variant="ghost" onClick={() => setOpenJob(j.name)}>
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
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
      <JobRunsDialog name={openJob} onClose={() => setOpenJob(null)} />
    </div>
  );
}
