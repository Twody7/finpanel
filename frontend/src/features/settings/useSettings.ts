import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type SettingView = components["schemas"]["SettingViewOut"];
export type ProbeResult = components["schemas"]["ProbeOut"];

export const useSettingsSchema = () =>
  useQuery({
    queryKey: ["settings-schema"],
    queryFn: async () => unwrap(await api.GET("/settings/schema")),
  });

export function useSetSetting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ key, value }: { key: string; value: unknown }) =>
      unwrap(
        await api.PUT("/settings/{key}", {
          params: { path: { key } },
          body: { value },
        }),
      ),
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ["settings-schema"] }),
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

export function useSetting<T>(key: string, fallback: T): T {
  const { data } = useSettingsSchema();
  const item = data?.find((s) => s.key === key);
  return (item?.value as T | null | undefined) ?? fallback;
}
