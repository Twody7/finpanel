import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { useToast } from "@/shared/ui/Toast";
import type { components } from "@/shared/api/schema";

export type Category = components["schemas"]["CategoryOut"];
export type CategoryIn = components["schemas"]["CategoryIn"];
export type CategoryPatch = components["schemas"]["CategoryPatch"];

/** The household's categories; with `includeTrackers`, every tracker's too (`tracker_id`). */
export const useCategories = (
  includeArchived = false,
  { includeTrackers = false }: { includeTrackers?: boolean } = {},
) =>
  useQuery({
    queryKey: includeTrackers
      ? ["categories", includeArchived, "trackers"]
      : ["categories", includeArchived],
    queryFn: async () =>
      unwrap(
        await api.GET("/categories", {
          params: {
            query: {
              include_archived: includeArchived,
              ...(includeTrackers ? { include_trackers: true } : {}),
            },
          },
        }),
      ),
  });

export function useCategoryMutations() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const toast = useToast();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["categories"] });
  // Every edit here is a silent PATCH/POST otherwise: say "Saved" once per change. Archive
  // is the exception and gets its own toast, with an Undo that restores the category.
  const done = () => {
    toast.push({ kind: "success", message: t("common.saved") });
    refresh();
  };
  const restore = useMutation({
    mutationFn: async (id: string) =>
      unwrap(
        await api.POST("/categories/{category_id}/restore", {
          params: { path: { category_id: id } },
        }),
      ),
    onSuccess: done,
  });
  return {
    restore,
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
      // Archiving is reversible, so an Undo in the toast beats a confirm dialog in front
      // of every click.
      onSuccess: (_data, id) => {
        toast.push({
          kind: "success",
          message: t("categories.archived"),
          action: {
            label: t("common.undo"),
            onClick: () => restore.mutate(id),
          },
        });
        refresh();
      },
    }),
    // Only for a category nothing uses (the server refuses one in use, 409): gone for good,
    // so the editor confirms first, and there is no Undo.
    remove: useMutation({
      mutationFn: async (id: string) => {
        await api.DELETE("/categories/{category_id}/permanent", {
          params: { path: { category_id: id } },
        });
      },
      onSuccess: () => {
        toast.push({ kind: "success", message: t("categories.deleted") });
        refresh();
      },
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
