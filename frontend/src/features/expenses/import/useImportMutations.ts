import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { ImportIn, ImportPreview } from "../api";

export function useImportMutations() {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["expenses"] });
  return {
    async preview(
      file: File,
      opts: {
        decimal?: "," | ".";
        orientations?: Record<string, "columns" | "rows">;
      },
    ): Promise<ImportPreview> {
      const form = new FormData();
      form.append("file", file);
      if (opts.decimal) form.append("decimal_separator", opts.decimal);
      if (opts.orientations)
        form.append("orientations", JSON.stringify(opts.orientations));
      // openapi-fetch sends FormData as-is, so the browser sets the multipart boundary.
      return unwrap(
        await api.POST("/expenses/import/preview", {
          body: form as unknown as never,
          bodySerializer: (b) => b as unknown as FormData,
        }),
      );
    },
    commit: useMutation({
      mutationFn: async (body: ImportIn) =>
        unwrap(await api.POST("/expenses/import", { body })),
      onSuccess: refresh,
    }),
    undo: useMutation({
      mutationFn: async (id: string) => {
        await api.DELETE("/expenses/imports/{import_id}", {
          params: { path: { import_id: id } },
        });
      },
      onSuccess: refresh,
    }),
  };
}
