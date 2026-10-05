import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Job = components["schemas"]["JobOut"];
export type JobRun = components["schemas"]["JobRunOut"];

const IDLE_POLL_MS = 15000;
const BUSY_POLL_MS = 3000;

/**
 * Every 3s while any job has a run queued or running, so the Jobs tab follows it from
 * queued to started to done; every 15s otherwise, to catch the scheduler's own runs.
 */
export const useJobs = () =>
  useQuery({
    queryKey: ["jobs"],
    queryFn: async () => unwrap(await api.GET("/jobs")),
    refetchInterval: (query) =>
      query.state.data?.some((j) => j.active_run) ? BUSY_POLL_MS : IDLE_POLL_MS,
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
    onSuccess: (run, name) => {
      // The queued run shows at once, from the response, rather than on the next poll.
      qc.setQueryData<Job[]>(["jobs"], (jobs) =>
        jobs?.map((j) => (j.name === name ? { ...j, active_run: run } : j)),
      );
      void qc.invalidateQueries({ queryKey: ["job-runs", name] });
    },
  });
}
