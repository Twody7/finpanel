import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { useToast } from "@/shared/ui/Toast";
import type { components } from "@/shared/api/schema";

export type Household = components["schemas"]["HouseholdOut"];
export type HouseholdPatch = components["schemas"]["HouseholdPatch"];
export type BootstrapRequest = components["schemas"]["BootstrapRequest"];
export type SetupProgress = components["schemas"]["SetupProgressIn"]["steps"];
export type EncryptionKey = components["schemas"]["EncryptionKeyOut"];

/** `enabled: false` while there is no session yet (the wizard before bootstrap): /household is 401. */
export const useHousehold = (enabled = true) =>
  useQuery({
    queryKey: ["household"],
    queryFn: async () => unwrap(await api.GET("/household")),
    enabled,
  });

/** Persist the wizard's per-step outcome so it reopens where the user left off. */
export function useSetSetupProgress() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (steps: SetupProgress) =>
      unwrap(await api.PUT("/setup/progress", { body: { steps } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["household"] }),
  });
}

export function useUpdateHousehold() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const toast = useToast();
  return useMutation({
    mutationFn: async (patch: HouseholdPatch) =>
      unwrap(await api.PATCH("/household", { body: patch })),
    onSuccess: () => {
      toast.push({ kind: "success", message: t("common.saved") });
      void qc.invalidateQueries({ queryKey: ["household"] });
    },
  });
}

export function useCompleteSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await api.POST("/setup/complete")),
    // Not `void`-ed: ReviewStep awaits this mutation and then immediately navigates to "/",
    // which AuthGuard guards on the session's `setup_completed` flag. Returning the
    // invalidateQueries promise here makes mutateAsync() wait for the session refetch to land
    // before that navigation happens, instead of racing it with a still-stale cached session.
    onSuccess: () => qc.invalidateQueries({ queryKey: ["session"] }),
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

/** The wizard's Encryption step: a generated key is included only until it is acknowledged. */
export const useEncryptionKey = () =>
  useQuery({
    queryKey: ["encryption-key"],
    queryFn: async () => unwrap(await api.GET("/setup/encryption-key")),
  });

export function useAcknowledgeEncryptionKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await api.POST("/setup/encryption-key/ack")),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["encryption-key"] });
      void qc.invalidateQueries({ queryKey: ["household"] });
    },
  });
}
