import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { useToast } from "@/shared/ui/Toast";
import type { components } from "@/shared/api/schema";

export type SettingView = components["schemas"]["SettingViewOut"];
export type ProbeResult = components["schemas"]["ProbeOut"];
export type KeypairView = components["schemas"]["KeypairOut"];

export const useSettingsSchema = (options: { staleTime?: number } = {}) =>
  useQuery({
    queryKey: ["settings-schema"],
    queryFn: async () => unwrap(await api.GET("/settings/schema")),
    ...options,
  });

export function useSetSetting() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ key, value }: { key: string; value: unknown }) =>
      unwrap(
        await api.PUT("/settings/{key}", {
          params: { path: { key } },
          body: { value },
        }),
      ),
    onSuccess: () => {
      toast.push({ kind: "success", message: t("common.saved") });
      void qc.invalidateQueries({ queryKey: ["settings-schema"] });
    },
  });
}

export function useUnsetSetting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (key: string) => {
      await api.DELETE("/settings/{key}", { params: { path: { key } } });
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ["settings-schema"] }),
  });
}

/** Groups that have a connection test registered server-side; drives whether a group's
 * "Test connection" button renders at all. */
export const useProbeGroups = () =>
  useQuery({
    queryKey: ["settings-probes"],
    queryFn: async () => unwrap(await api.GET("/settings/probes")).groups,
  });

export function useProbe() {
  return useMutation({
    mutationFn: async (group: string) =>
      unwrap(
        await api.POST("/settings/probe/{group}", {
          params: { path: { group } },
        }),
      ),
  });
}

/**
 * This install's Enable Banking callback URL, built by the server from FINPANEL_PUBLIC_URL.
 * Shared by the callback step and the guide's https warning, so both read one request.
 */
export const useCallbackUrl = () =>
  useQuery({
    queryKey: ["banking", "callback-url"],
    queryFn: async () => unwrap(await api.GET("/banking/callback-url")),
  });

/** The stored Enable Banking public key, or null if none has been generated yet. */
export const useEnableBankingCertificate = () =>
  useQuery({
    queryKey: ["eb-certificate"],
    queryFn: async (): Promise<KeypairView | null> => {
      try {
        return unwrap(await api.GET("/settings/enable-banking/certificate"));
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    },
  });

export function useGenerateKeypair() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      unwrap(await api.POST("/settings/enable-banking/keypair")),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["settings-schema"] });
      void qc.invalidateQueries({ queryKey: ["eb-certificate"] });
    },
  });
}

export function useSetting<T>(key: string, fallback: T): T {
  const { data } = useSettingsSchema();
  const item = data?.find((s) => s.key === key);
  return (item?.value as T | null | undefined) ?? fallback;
}
