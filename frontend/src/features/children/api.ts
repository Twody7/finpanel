import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { DEFAULT_PAGES } from "@/app/navigation";
import { useSetting, useSettingsSchema } from "@/features/settings/useSettings";
import { investmentsKeys } from "@/features/investments/api";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

type S = components["schemas"];
export type Child = S["ChildOut"];
export type Children = S["ChildrenOut"];
export type Moved = S["MovedOut"];

/** One read for every screen that names a child: Admin, Children, Manage account, the
 *  Accounts tab and the Trade dialog. */
export const childrenKeys = {
  all: ["household", "children"] as const,
};

/** The Children page is on: only Admin → General's Children's savings switch turns it on. */
export const useChildrenPageOn = () =>
  useSetting<string[]>("navigation.enabled_pages", DEFAULT_PAGES).includes(
    "children",
  );

/** Whether children are on, and each child (oldest first) with what they own. */
export const useChildren = (opts: { enabled?: boolean } = {}) =>
  useQuery({
    enabled: opts.enabled ?? true,
    queryKey: childrenKeys.all,
    queryFn: async () => unwrap(await api.GET("/household/children")),
  });

/**
 * The children a household screen offers (For fields, Belongs to, the Accounts tab's badge):
 * none while the switch is off, and nothing is read then.
 */
export function useActiveChildren(): Child[] {
  const on = useChildrenPageOn();
  const children = useChildren({ enabled: on });
  return on && children.data?.enabled ? children.data.children : [];
}

/**
 * A child's name as household screens show it (`useActiveChildren`), and whether it is still
 * being read: undefined once read means the child isn't listed (children turned off, or gone).
 */
export function useChildName(id: string | null | undefined): {
  name: string | undefined;
  pending: boolean;
} {
  // Until the menu's settings are read, whether children are on isn't known either.
  const settings = useSettingsSchema();
  const on = useChildrenPageOn();
  const children = useChildren({ enabled: on && !!id });
  const listed = on && children.data?.enabled ? children.data.children : [];
  return {
    name: listed.find((c) => c.id === id)?.name,
    pending: !!id && (settings.isPending || (on && children.isPending)),
  };
}

/** Everything a child's change can move: the names, the counts, whose figures are whose. */
export function refreshAfterChildren(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: childrenKeys.all }),
    qc.invalidateQueries({ queryKey: investmentsKeys.overviews }),
    qc.invalidateQueries({ queryKey: ["accounts"] }),
  ]);
}

/** The switch: adds or removes the Children page; refused while a child owns something. */
export function useSwitchChildren() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) =>
      unwrap(
        await api.PUT("/household/children/enabled", { body: { enabled } }),
      ),
    onSuccess: (data) => {
      qc.setQueryData(childrenKeys.all, data);
      // The menu reads `navigation.enabled_pages`.
      return qc.invalidateQueries({ queryKey: ["settings-schema"] });
    },
  });
}

export function useAddChild() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) =>
      unwrap(await api.POST("/household/children", { body: { name } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: childrenKeys.all }),
  });
}

export function useRenameChild() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) =>
      unwrap(
        await api.PATCH("/household/children/{child_id}", {
          params: { path: { child_id: id } },
          body: { name },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: childrenKeys.all }),
  });
}

/** Removes a child: what they owned goes back to the household (the answer counts it). */
export function useRemoveChild() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(
        await api.DELETE("/household/children/{child_id}", {
          params: { path: { child_id: id } },
        }),
      ),
    onSuccess: () => refreshAfterChildren(qc),
  });
}
