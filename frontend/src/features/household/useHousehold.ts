import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Household = components["schemas"]["HouseholdOut"];
export type HouseholdPatch = components["schemas"]["HouseholdPatch"];
export type BootstrapRequest = components["schemas"]["BootstrapRequest"];

export const useHousehold = () =>
  useQuery({
    queryKey: ["household"],
    queryFn: async () => unwrap(await api.GET("/household")),
  });

export function useUpdateHousehold() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: HouseholdPatch) =>
      unwrap(await api.PATCH("/household", { body: patch })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["household"] }),
  });
}

export function useCompleteSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await api.POST("/setup/complete")),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["session"] }),
  });
}

export function useBootstrap() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: BootstrapRequest) =>
      unwrap(await api.POST("/setup/bootstrap", { body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["session"] });
      void qc.invalidateQueries({ queryKey: ["setup-status"] });
    },
  });
}
