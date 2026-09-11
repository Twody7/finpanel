import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Job = components["schemas"]["JobOut"];
export type JobRun = components["schemas"]["JobRunOut"];

const IDLE_POLL_MS = 15000;
const BUSY_POLL_MS = 3000;

/**
 * `fastUntil` is a timestamp: until it passes, poll every 3s instead of every 15s. A manual
 * run only enqueues, and the worker picks queued rows up every 10s, so the default interval
 * can leave the table looking untouched for 25 seconds after the button was pressed.
 */
export const useJobs = (fastUntil = 0) =>
  useQuery({
    queryKey: ["jobs"],
    queryFn: async () => unwrap(await api.GET("/jobs")),
    refetchInterval: () =>
      Date.now() < fastUntil ? BUSY_POLL_MS : IDLE_POLL_MS,
  });

export const useJobRuns = (name: string) =>
  useQuery({
    queryKey: ["job-runs", name],
    queryFn: async () =>
      unwrap(
        await api.GET("/jobs/{name}/runs", { params: { path: { name } } }),
      ),
    enabled: !!name,
  });

export function useRunJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) =>
      unwrap(
        await api.POST("/jobs/{name}/run", { params: { path: { name } } }),
      ),
    onSuccess: (_data, name) => {
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      void qc.invalidateQueries({ queryKey: ["job-runs", name] });
    },
  });
}
