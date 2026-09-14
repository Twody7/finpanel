import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { useToast } from "@/shared/ui/Toast";
import { useSettingsSchema } from "@/features/settings/useSettings";
import type { components } from "@/shared/api/schema";

export type Account = components["schemas"]["AccountOut"];
export type Connection = components["schemas"]["ConnectionOut"];
export type Bank = components["schemas"]["BankOut"];
export type ManualAccountIn = components["schemas"]["ManualAccountIn"];
export type AccountPatch = components["schemas"]["AccountPatch"];

const IDLE_POLL_MS = 60000;
const BUSY_POLL_MS = 5000;

/**
 * `boostUntil` is a timestamp: until it passes, poll every 5s instead of every minute.
 * Coming back from a bank, the accounts exist but their first sync has not run, so the
 * balances fill in over the following minutes. Same shape as `useJobs`'s `fastUntil`.
 */
export const useAccounts = (boostUntil = 0) =>
  useQuery({
    queryKey: ["accounts"],
    queryFn: async () => unwrap(await api.GET("/accounts")),
    refetchInterval: () =>
      Date.now() < boostUntil ? BUSY_POLL_MS : IDLE_POLL_MS,
  });

export const useArchivedAccounts = () =>
  useQuery({
    queryKey: ["accounts", "archived"],
    queryFn: async () =>
      unwrap(
        await api.GET("/accounts", {
          params: { query: { include_archived: true } },
        }),
      ),
  });

export const useConnections = () =>
  useQuery({
    queryKey: ["banking", "connections"],
    queryFn: async () => unwrap(await api.GET("/banking/connections")),
  });

/** Only fetched once a country is chosen: the list is a live provider call. */
export const useBanks = (country: string) =>
  useQuery({
    queryKey: ["banking", "banks", country],
    queryFn: async () =>
      unwrap(
        await api.GET("/banking/banks", { params: { query: { country } } }),
      ),
    enabled: country.length === 2,
  });

/**
 * Whether an Enable Banking application id is stored. Without one, connecting cannot work,
 * and a dead button that fails on click is worse than no button.
 *
 * Reuses `useSettingsSchema` (key `["settings-schema"]`) rather than issuing its own query
 * on `/settings/schema`: the settings mutations already invalidate that key, so saving an
 * application id in the Integrations tab refreshes this tab too.
 */
export function useEnableBankingConfigured() {
  const query = useSettingsSchema();
  const configured = (query.data ?? []).some(
    (s) => s.key === "enable_banking.app_id" && s.is_set,
  );
  return { configured, isPending: query.isPending };
}

export function useAccountMutations() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const toast = useToast();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["accounts"] });
  const saved = () => {
    toast.push({ kind: "success", message: t("common.saved") });
    refresh();
  };
  return {
    createManual: useMutation({
      mutationFn: async (body: ManualAccountIn) =>
        unwrap(await api.POST("/accounts", { body })),
      onSuccess: saved,
    }),
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: AccountPatch }) =>
        unwrap(
          await api.PATCH("/accounts/{account_id}", {
            params: { path: { account_id: id } },
            body: patch,
          }),
        ),
      onSuccess: saved,
    }),
    setBalance: useMutation({
      mutationFn: async ({ id, amount }: { id: string; amount: string }) =>
        unwrap(
          await api.PUT("/accounts/{account_id}/balance", {
            params: { path: { account_id: id } },
            body: { amount },
          }),
        ),
      onSuccess: saved,
    }),
    archive: useMutation({
      mutationFn: async (id: string) => {
        await api.DELETE("/accounts/{account_id}", {
          params: { path: { account_id: id } },
        });
      },
      onSuccess: () => {
        refresh();
        void qc.invalidateQueries({ queryKey: ["accounts", "archived"] });
      },
    }),
    restore: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/accounts/{account_id}/restore", {
            params: { path: { account_id: id } },
          }),
        ),
      onSuccess: () => {
        refresh();
        void qc.invalidateQueries({ queryKey: ["accounts", "archived"] });
      },
    }),
    syncNow: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/accounts/{account_id}/sync", {
            params: { path: { account_id: id } },
          }),
        ),
      // The account name goes in the message: eight identical "Sync started" toasts would
      // be collapsed into one by the toast provider's de-duplication, and would not say
      // which account anyway.
      onSuccess: () => refresh(),
    }),
  };
}

export function useConnectionMutations() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["banking", "connections"] });
    void qc.invalidateQueries({ queryKey: ["accounts"] });
  };
  return {
    authorize: useMutation({
      mutationFn: async (body: {
        aspsp_name: string;
        aspsp_country: string;
        psu_type: "personal" | "business";
      }) => unwrap(await api.POST("/banking/authorizations", { body })),
    }),
    reconnect: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/banking/connections/{connection_id}/reconnect", {
            params: { path: { connection_id: id } },
          }),
        ),
    }),
    remove: useMutation({
      mutationFn: async (id: string) => {
        await api.DELETE("/banking/connections/{connection_id}", {
          params: { path: { connection_id: id } },
        });
      },
      onSuccess: refresh,
    }),
  };
}
