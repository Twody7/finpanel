import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { ImportIn, ImportPreview } from "../api";
import { UploadInterrupted } from "./uploadErrors";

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
      const res = await api
        .POST("/expenses/import/preview", {
          body: form as unknown as never,
          bodySerializer: (b) => b as unknown as FormData,
        })
        .catch((e: unknown) => {
          // fetch itself rejected: no HTTP answer came back, so the browser couldn't send the
          // file (still downloading, changed or locked while being read). An ApiError is an
          // answer and passes through.
          throw e instanceof TypeError ? new UploadInterrupted() : e;
        });
      return unwrap(res);
    },
    commit: useMutation({
      mutationFn: async (body: ImportIn) =>
        unwrap(await api.POST("/expenses/import", { body })),
      onSuccess: refresh,
    }),
  };
}
