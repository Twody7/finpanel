import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_PAGES } from "@/app/navigation";
import { useSetting } from "@/features/settings/useSettings";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

type S = components["schemas"];
export type NetWorth = S["NetWorthOut"];
export type NetWorthChange = S["NetWorthChangeOut"];
export type LeftOut = S["LeftOutOut"];
export type HistoryPoint = S["HistoryPointOut"];
export type Item = S["ItemOut"];
export type ItemIn = S["ItemIn"];
export type ItemPatch = S["ItemPatch"];
export type ItemKind = Item["kind"];
export type ValueIn = S["ValueIn"];
export type Value = S["ValueOut"];

/** Everything under "networth", so one invalidation refreshes the figures, history and items. */
export const networthKeys = {
  all: ["networth"] as const,
  summary: ["networth", "summary"] as const,
  history: ["networth", "history"] as const,
  items: ["networth", "items"] as const,
  values: (itemId: string) => ["networth", "items", itemId, "values"] as const,
};

/** The Net worth page is on: screens outside it (Home) read its figures only then. */
export const useNetWorthPageOn = () =>
  useSetting<string[]>("navigation.enabled_pages", DEFAULT_PAGES).includes(
    "networth",
  );

/**
 * Today's Total and Liquid, the split, both changes and what was left out. Read again on
 * focus: balances and prices move during the day. `retry: false` where a screen waits on the
 * read and a failure only drops a figure (Home).
 */
export const useNetWorth = (opts: { enabled?: boolean; retry?: false } = {}) =>
  useQuery({
    enabled: opts.enabled ?? true,
    ...(opts.retry === false ? { retry: false } : {}),
    queryKey: networthKeys.summary,
    queryFn: async () => unwrap(await api.GET("/networth")),
    refetchOnWindowFocus: true,
  });

/** One point per month end, oldest first, then today. */
export const useNetWorthHistory = () =>
  useQuery({
    queryKey: networthKeys.history,
    queryFn: async () => unwrap(await api.GET("/networth/history")),
  });

/** The things owned and the debts, each with its newest value. */
export const useItems = () =>
  useQuery({
    queryKey: networthKeys.items,
    queryFn: async () => unwrap(await api.GET("/networth/items")),
  });

/** An item's dated values, newest first. */
export const useValues = (itemId: string, opts: { enabled?: boolean } = {}) =>
  useQuery({
    enabled: opts.enabled ?? true,
    queryKey: networthKeys.values(itemId),
    queryFn: async () =>
      unwrap(
        await api.GET("/networth/items/{item_id}/values", {
          params: { path: { item_id: itemId } },
        }),
      ),
  });

/** A write changes the figures, the history and the list alike: refresh all of them. */
function useNetWorthMutation<Vars, Out>(
  mutationFn: (vars: Vars) => Promise<Out>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => qc.invalidateQueries({ queryKey: networthKeys.all }),
  });
}

export const useAddItem = () =>
  useNetWorthMutation(async (body: ItemIn) =>
    unwrap(await api.POST("/networth/items", { body })),
  );

export const useUpdateItem = () =>
  useNetWorthMutation(async ({ id, patch }: { id: string; patch: ItemPatch }) =>
    unwrap(
      await api.PATCH("/networth/items/{item_id}", {
        params: { path: { item_id: id } },
        body: patch,
      }),
    ),
  );

// A delete answers 204, no body: there is nothing to unwrap (unwrap would throw on it).
export const useDeleteItem = () =>
  useNetWorthMutation(async (id: string) => {
    await api.DELETE("/networth/items/{item_id}", {
      params: { path: { item_id: id } },
    });
  });

export const useAddValue = () =>
  useNetWorthMutation(
    async ({ itemId, value }: { itemId: string; value: ValueIn }) =>
      unwrap(
        await api.POST("/networth/items/{item_id}/values", {
          params: { path: { item_id: itemId } },
          body: value,
        }),
      ),
  );

export const useUpdateValue = () =>
  useNetWorthMutation(
    async ({
      itemId,
      valueId,
      value,
    }: {
      itemId: string;
      valueId: string;
      value: ValueIn;
    }) =>
      unwrap(
        await api.PATCH("/networth/items/{item_id}/values/{value_id}", {
          params: { path: { item_id: itemId, value_id: valueId } },
          body: value,
        }),
      ),
  );

export const useDeleteValue = () =>
  useNetWorthMutation(
    async ({ itemId, valueId }: { itemId: string; valueId: string }) => {
      await api.DELETE("/networth/items/{item_id}/values/{value_id}", {
        params: { path: { item_id: itemId, value_id: valueId } },
      });
    },
  );
