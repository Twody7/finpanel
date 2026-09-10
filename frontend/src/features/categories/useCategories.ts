import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Category = components["schemas"]["CategoryOut"];
export type CategoryIn = components["schemas"]["CategoryIn"];
export type CategoryPatch = components["schemas"]["CategoryPatch"];

export const useCategories = (includeArchived = false) =>
  useQuery({
    queryKey: ["categories", includeArchived],
    queryFn: async () =>
      unwrap(
        await api.GET("/categories", {
          params: { query: { include_archived: includeArchived } },
        }),
      ),
  });

export function useCategoryMutations() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ["categories"] });
  return {
    create: useMutation({
      mutationFn: async (b: CategoryIn) =>
        unwrap(await api.POST("/categories", { body: b })),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: CategoryPatch }) =>
        unwrap(
          await api.PATCH("/categories/{category_id}", {
            params: { path: { category_id: id } },
            body: patch,
          }),
        ),
      onSuccess: done,
    }),
    archive: useMutation({
      mutationFn: async (id: string) => {
        await api.DELETE("/categories/{category_id}", {
          params: { path: { category_id: id } },
        });
      },
      onSuccess: done,
    }),
    restore: useMutation({
      mutationFn: async (id: string) =>
        unwrap(
          await api.POST("/categories/{category_id}/restore", {
            params: { path: { category_id: id } },
          }),
        ),
      onSuccess: done,
    }),
    reorder: useMutation({
      mutationFn: async (ids: string[]) => {
        await api.PUT("/categories/order", { body: { ids } });
      },
      onSuccess: done,
    }),
    seed: useMutation({
      mutationFn: async () => unwrap(await api.POST("/categories/seed")),
      onSuccess: done,
    }),
  };
}
