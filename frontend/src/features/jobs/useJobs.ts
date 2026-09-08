import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Job = components["schemas"]["JobOut"];
export type JobRun = components["schemas"]["JobRunOut"];

export const useJobs = () =>
  useQuery({
    queryKey: ["jobs"],
    queryFn: async () => unwrap(await api.GET("/jobs")),
    refetchInterval: 15000,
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
