import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { ImportIn, ImportPreview } from "../api";
import { UploadInterrupted } from "./uploadErrors";

/** How a spreadsheet is read again: its decimal mark, and sheets turned. */
export type PreviewOptions = {
  decimal?: "," | ".";
  orientations?: Record<string, "columns" | "rows">;
};

/**
 * A spreadsheet preview's multipart body. openapi-fetch sends FormData as-is (pass
 * `bodySerializer: asForm`), so the browser sets the multipart boundary.
 */
export function previewForm(file: File, opts: PreviewOptions): FormData {
  const form = new FormData();
  form.append("file", file);
  if (opts.decimal) form.append("decimal_separator", opts.decimal);
  if (opts.orientations)
    form.append("orientations", JSON.stringify(opts.orientations));
  return form;
}

export const asForm = (b: unknown) => b as FormData;

/**
 * fetch itself rejected: no HTTP answer came back, so the browser couldn't send the file
 * (still downloading, changed or locked while being read). An ApiError is an answer and
 * passes through.
 */
export const uploadFailure = (e: unknown): unknown =>
  e instanceof TypeError ? new UploadInterrupted() : e;

export function useImportMutations() {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["expenses"] });
  return {
    async preview(file: File, opts: PreviewOptions): Promise<ImportPreview> {
      const res = await api
        .POST("/expenses/import/preview", {
          body: previewForm(file, opts) as unknown as never,
          bodySerializer: asForm,
        })
        .catch((e: unknown) => {
          throw uploadFailure(e);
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
