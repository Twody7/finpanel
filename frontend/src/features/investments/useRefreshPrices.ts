import { useEffect, useState } from "react";
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { useToast } from "@/shared/ui/Toast";
import type { components } from "@/shared/api/schema";
import { investmentsKeys } from "./api";
import { clockTime } from "./units";

export type JobRun = components["schemas"]["JobRunOut"];

/** How often the run is asked about: the worker picks queued runs up every 10s. */
const POLL_MS = 2000;
/** Past this the button stops spinning and the toast points at Admin → Jobs. */
export const TIMEOUT_MS = 120_000;

/**
 * A job run, asked about every 2 s while `enabled`: Refresh prices follows its run with it, and
 * so does the broker import's result (the price refresh its commit queued).
 */
export const useJobRun = (runId: string | null, enabled: boolean) =>
  useQuery({
    queryKey: ["job-run", runId],
    enabled: enabled && runId !== null,
    queryFn: async () =>
      unwrap(
        await api.GET("/jobs/runs/{run_id}", {
          params: { path: { run_id: runId! } },
        }),
      ),
    refetchInterval: POLL_MS,
    // A hidden tab keeps asking, so coming back never meets a false "still running".
    refetchIntervalInBackground: true,
    retry: false,
  });

/**
 * A price refresh queued elsewhere for the ↻ to follow: the broker import's commit queues one
 * (`prices_run`), and the ↻ spins until it ends, then reads the overview again, wherever the
 * person is by then (the import's dialog may be long closed). Kept in the query cache, so a ↻
 * that mounts later (a first import, from the empty page) still finds it.
 */
export const PRICES_RUN_KEY = ["investments", "prices-run"] as const;

export function followPricesRun(qc: QueryClient, run: JobRun) {
  qc.setQueryData(["job-run", run.id], run);
  qc.setQueryData(PRICES_RUN_KEY, run.id);
}

/** A price refresh that ended: whether any price came, or there was none to get. */
export function pricesCame(done: JobRun) {
  if (done.status !== "success") return false;
  const metadata = done.metadata as Record<string, unknown>;
  const failed = typeof metadata.failed === "number" ? metadata.failed : 0;
  const refreshed =
    typeof metadata.refreshed === "number" ? metadata.refreshed : 0;
  return refreshed > 0 || failed === 0;
}

/**
 * Refresh prices (Ruling 52): one request queues the household's price refresh (or hands back
 * the one already queued or running), then the run is followed until it finishes, and the
 * overview is read again before the button stops spinning. Busy for all of that, not just the
 * request. `nextAllowedAt` is the overview's: until then the server answers 429, so the button
 * waits, and re-renders the moment the wait is over.
 */
export function useRefreshPrices(nextAllowedAt: string | null) {
  const { t } = useTranslation();
  const locale = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  // "following": polling the run; "settling": it finished, the overview is being read again.
  const [runId, setRunId] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "following" | "settling">("idle");

  const start = useMutation({
    mutationFn: async () =>
      unwrap(await api.POST("/investments/prices/refresh")),
  });

  const run = useJobRun(runId, phase === "following");

  // A run queued elsewhere (the import's): followed as if this ↻ had asked for it.
  const adopted = useQuery({
    queryKey: PRICES_RUN_KEY,
    queryFn: () => null as string | null,
    initialData: null,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
  useEffect(() => {
    if (!adopted || phase !== "idle") return;
    qc.setQueryData(PRICES_RUN_KEY, null);
    setRunId(adopted);
    setPhase("following");
  }, [adopted, phase, qc]);

  const timeAt = (iso: string) => clockTime(new Date(iso), locale);

  function settle(message?: Parameters<typeof toast.push>[0]) {
    setPhase("settling");
    void qc
      .invalidateQueries({ queryKey: investmentsKeys.overviews })
      .finally(() => {
        setPhase("idle");
        setRunId(null);
        if (message) toast.push(message);
      });
  }

  useEffect(() => {
    if (phase !== "following") return;
    const done = run.data as JobRun | undefined;
    if (done?.status !== "success" && done?.status !== "failed") return;
    settle(outcome(done));
    // `settle` and `outcome` read only stable values and the run itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.data, phase]);

  // A run that can't be asked about (gone, or the network): say so now, not after two minutes.
  useEffect(() => {
    if (phase !== "following" || !run.isError) return;
    settle({
      kind: "error",
      message: t("investments.refresh.notStarted", {
        error: errorMessage(run.error, t),
      }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.isError, phase]);

  // A run that never finishes (the worker is down) stops spinning and says where it is.
  useEffect(() => {
    if (phase !== "following") return;
    const id = setTimeout(
      () => settle({ kind: "info", message: t("investments.refresh.slow") }),
      TIMEOUT_MS,
    );
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, runId]);

  /** What a finished run says: nothing when any price came (the ⓘ icons name what is
   * unpriced or stale), an error only when nothing came and a listing had been priced before. */
  function outcome(done: JobRun) {
    if (done.status === "failed")
      return {
        kind: "error" as const,
        message: t("investments.refresh.crashed"),
      };
    if (pricesCame(done)) return undefined;
    const metadata = done.metadata as Record<string, unknown>;
    const failed = typeof metadata.failed === "number" ? metadata.failed : 0;
    return {
      kind: "error" as const,
      message: t("investments.refresh.noneCame", { count: failed }),
    };
  }

  // Re-render when the wait is over, so the button comes back on its own.
  const waitUntil = nextAllowedAt ? Date.parse(nextAllowedAt) : NaN;
  const [, wake] = useState(0);
  const waiting = Number.isFinite(waitUntil) && waitUntil > Date.now();
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(
      () => wake((n) => n + 1),
      waitUntil - Date.now() + 50,
    );
    return () => clearTimeout(id);
  }, [waiting, waitUntil]);

  const busy = start.isPending || phase !== "idle";

  function refresh() {
    if (busy || waiting) return;
    start
      .mutateAsync()
      .then((queued) => {
        qc.setQueryData(["job-run", queued.id], queued);
        setRunId(queued.id);
        setPhase("following");
      })
      .catch((e: unknown) => {
        if (isApiError(e) && e.status === 429) {
          const retryAt = e.extensions.retry_at;
          // The overview carries the wait too: read it so the button shows it.
          void qc.invalidateQueries({ queryKey: investmentsKeys.overviews });
          toast.push({
            kind: "error",
            message:
              typeof retryAt === "string"
                ? t("investments.refresh.tooSoon", { time: timeAt(retryAt) })
                : t("investments.refresh.tooSoonNoTime"),
          });
          return;
        }
        toast.push({
          kind: "error",
          message: t("investments.refresh.notStarted", {
            error: errorMessage(e, t),
          }),
        });
      });
  }

  return {
    refresh,
    busy,
    /** The local time the wait ends ("14:05"), while there is one. */
    waitingUntil: waiting && nextAllowedAt ? timeAt(nextAllowedAt) : null,
  };
}
