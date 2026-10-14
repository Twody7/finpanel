import { useMemo } from "react";
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

type S = components["schemas"];
export type Plan = S["PlanOut"];
export type PlanStatus = Plan["status"];
export type PlanSettings = S["PlanSettingsOut"];
export type PlanAccount = S["PlanAccountOut"];
export type PlanAccountIn = S["PlanAccountIn"];
export type PlanCurrent = S["PlanCurrentOut"];
export type EverydayCash = S["EverydayCashOut"];
export type Transfer = S["TransferOut"];
export type IncomeLine = S["IncomeLineOut"];
export type BillLine = S["BillLineOut"];
export type OneOff = S["OneOffOut"];
export type OneOffIn = S["OneOffIn"];
export type OneOffPatch = S["OneOffPatch"];
export type LineIn = S["LineIn"];
export type RoundingStep = PlanSettings["rounding_step"];

export const planKeys = {
  all: ["plan"] as const,
  settings: ["plan", "settings"] as const,
  current: ["plan", "current"] as const,
  everyday: ["plan", "everyday"] as const,
  month: (month: string) => ["plan", "month", month] as const,
  /** Line and one-off edits of a month, so the Confirm button can wait for them. */
  editing: (month: string) => ["plan", "editing", month] as const,
};

export const usePlan = (month: string) =>
  useQuery({
    queryKey: planKeys.month(month),
    queryFn: async () =>
      unwrap(await api.GET("/plan/{month}", { params: { path: { month } } })),
  });

export const usePlanSettings = () =>
  useQuery({
    queryKey: planKeys.settings,
    queryFn: async () => unwrap(await api.GET("/plan/settings")),
  });

export const usePlanCurrent = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: planKeys.current,
    queryFn: async () => unwrap(await api.GET("/plan/current")),
  });

/** The everyday accounts' cash and buffers, live, for Home (`accounts: 0`: no everyday role). */
export const useEverydayCash = () =>
  useQuery({
    // No retry: Home's band waits on this read, and a failure only drops the line.
    retry: false,
    queryKey: planKeys.everyday,
    queryFn: async () => unwrap(await api.GET("/plan/everyday")),
  });

/**
 * Every plan mutation answers with the refreshed month: it replaces the cached plan in place,
 * and Home's figure refetches. Callers use `mutateAsync` (one call per click).
 */
function usePlanMutation<V>(
  month: string,
  fn: (v: V) => Promise<Plan>,
  mutationKey?: readonly unknown[],
) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey,
    mutationFn: fn,
    onSuccess: (plan) => {
      qc.setQueryData(planKeys.month(month), plan);
      void qc.invalidateQueries({ queryKey: planKeys.current });
    },
  });
}

const path = (month: string) => ({ params: { path: { month } } });

export const useStartAnyway = (month: string) =>
  usePlanMutation(month, async () =>
    unwrap(await api.POST("/plan/{month}/start-anyway", path(month))),
  );

export const useConfirmPlan = (month: string) =>
  usePlanMutation(month, async (acknowledgeOpenPrevious: boolean) =>
    unwrap(
      await api.POST("/plan/{month}/confirm", {
        ...path(month),
        body: { acknowledge_open_previous: acknowledgeOpenPrevious },
      }),
    ),
  );

export const useReopenPlan = (month: string) =>
  usePlanMutation(month, async () =>
    unwrap(await api.POST("/plan/{month}/reopen", path(month))),
  );

export const useSetLine = (month: string) =>
  usePlanMutation(
    month,
    async (v: { ruleId: string; body: LineIn }) =>
      unwrap(
        await api.PUT("/plan/{month}/lines/{rule_id}", {
          params: { path: { month, rule_id: v.ruleId } },
          body: v.body,
        }),
      ),
    planKeys.editing(month),
  );

export const useAddOneOff = (month: string) =>
  usePlanMutation(
    month,
    async (body: OneOffIn) =>
      unwrap(
        await api.POST("/plan/{month}/one-offs", { ...path(month), body }),
      ),
    planKeys.editing(month),
  );

export const useUpdateOneOff = (month: string) =>
  usePlanMutation(
    month,
    async (v: { id: string; body: OneOffPatch }) =>
      unwrap(
        await api.PATCH("/plan/{month}/one-offs/{line_id}", {
          params: { path: { month, line_id: v.id } },
          body: v.body,
        }),
      ),
    planKeys.editing(month),
  );

export const useDeleteOneOff = (month: string) =>
  usePlanMutation(
    month,
    async (id: string) =>
      unwrap(
        await api.DELETE("/plan/{month}/one-offs/{line_id}", {
          params: { path: { month, line_id: id } },
        }),
      ),
    planKeys.editing(month),
  );

export const useSetTransferState = (month: string) =>
  usePlanMutation(
    month,
    async (v: { id: string; state: "todo" | "manual" | "skipped" }) =>
      unwrap(
        await api.PATCH("/plan/{month}/transfers/{transfer_id}", {
          params: { path: { month, transfer_id: v.id } },
          body: { state: v.state },
        }),
      ),
  );

export function useRecordBalance(month: string) {
  const qc = useQueryClient();
  const m = usePlanMutation(month, async (id: string) =>
    unwrap(
      await api.POST("/plan/{month}/transfers/{transfer_id}/record-balance", {
        params: { path: { month, transfer_id: id } },
      }),
    ),
  );
  return {
    ...m,
    mutateAsync: async (id: string) => {
      const plan = await m.mutateAsync(id);
      void qc.invalidateQueries({ queryKey: ["accounts"] });
      return plan;
    },
  };
}

export const useCloseMonth = (month: string) =>
  usePlanMutation(month, async () =>
    unwrap(await api.POST("/plan/{month}/close", path(month))),
  );

export const useRecloseMonth = (month: string) =>
  usePlanMutation(month, async () =>
    unwrap(await api.POST("/plan/{month}/reclose", path(month))),
  );

/** A new role can move the account in or out of Expenses (`in_expenses`), so the accounts
 *  and every Expenses figure refresh with the plan. */
function roleSaved(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: planKeys.all });
  void qc.invalidateQueries({ queryKey: ["accounts"] });
  void qc.invalidateQueries({ queryKey: ["expenses"] });
}

export function useSetRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { accountId: string; body: PlanAccountIn }) => {
      await api.PUT("/plan/settings/accounts/{account_id}", {
        params: { path: { account_id: v.accountId } },
        body: v.body,
      });
    },
    onSuccess: () => roleSaved(qc),
  });
}

export function useRemoveRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (accountId: string) => {
      await api.DELETE("/plan/settings/accounts/{account_id}", {
        params: { path: { account_id: accountId } },
      });
    },
    onSuccess: () => roleSaved(qc),
  });
}

/**
 * Saves one account's role as drafted: a body is a PUT, null ("Not in the routine") a
 * DELETE. Resolves once saved; a refusal is thrown for the caller to show beside the row.
 */
export function useSaveRole() {
  const setRole = useSetRole();
  const removeRole = useRemoveRole();
  return {
    pending: setRole.isPending || removeRole.isPending,
    save: async (accountId: string, body: PlanAccountIn | null) => {
      if (body === null) await removeRole.mutateAsync(accountId);
      else await setRole.mutateAsync({ accountId, body });
    },
  };
}

/** Each listed account's part in the monthly plan, by account id (a null role: not in the
 *  routine). Read from the plan's settings, which the Accounts tab shares with Admin. */
export function useAccountRoles(): ReadonlyMap<string, PlanAccount> {
  const settings = usePlanSettings();
  return useMemo(
    () =>
      new Map((settings.data?.accounts ?? []).map((a) => [a.account_id, a])),
    [settings.data],
  );
}
