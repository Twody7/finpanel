import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  asForm,
  previewForm,
  uploadFailure,
  type PreviewOptions,
} from "@/features/expenses/import/useImportMutations";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

type S = components["schemas"];
export type UtilitiesOut = S["UtilitiesOut"];
export type UtilityOut = S["UtilityOut"];
export type UtilityMonthOut = S["UtilityMonthOut"];
export type UtilityChangesOut = S["UtilityChangesOut"];
export type UtilityChangeOut = S["UtilityChangeOut"];
export type UtilityImportPreview = S["UtilityImportPreviewOut"];
export type UtilityImportIn = S["UtilityImportIn"];
export type UtilityImportOut = S["UtilityImportOut"];

export const utilitiesKeys = {
  all: ["utilities"] as const,
  year: (y: number) => ["utilities", y] as const,
};

/**
 * A year of every utility: readings, Paid, Per unit and their comparisons. Stepping years
 * keeps the shown year until the next one arrives, so the page never flashes skeletons.
 * `enabled: false` asks nothing (a year before the first there is).
 */
export const useUtilities = (year: number, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: utilitiesKeys.year(year),
    queryFn: async () =>
      unwrap(await api.GET("/utilities", { params: { query: { year } } })),
    placeholderData: keepPreviousData,
    enabled: opts.enabled ?? true,
  });

export type ReadingVars = {
  categoryId: string;
  /** "YYYY-MM". */
  month: string;
  /** A decimal string, or null to clear the month's reading. */
  consumption: string | null;
};

/**
 * Types or clears one month's reading. The shown year refreshes, and so does the next one:
 * its comparisons read this year's months. Callers commit through `mutateAsync`, one call
 * per commit, so every cell's own commit settles (CLAUDE.md: never `mutate` in a loop).
 */
export function useSetReading() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ categoryId, month, consumption }: ReadingVars) => {
      await api.PUT("/utilities/{category_id}/months/{month}", {
        params: { path: { category_id: categoryId, month } },
        body: { consumption },
      });
    },
    onSuccess: (_out, { month }) => {
      const year = Number(month.slice(0, 4));
      void qc.invalidateQueries({ queryKey: utilitiesKeys.year(year) });
      void qc.invalidateQueries({ queryKey: utilitiesKeys.year(year + 1) });
    },
  });
}

/**
 * Reads a year's workbook (UX §9): its sheets as written, and the utility each sheet's name
 * matches. Nothing is stored. A file the browser couldn't send is an `UploadInterrupted`.
 */
export const useImportPreview = () =>
  useMutation({
    mutationFn: async ({
      file,
      ...opts
    }: { file: File } & PreviewOptions): Promise<UtilityImportPreview> => {
      const res = await api
        .POST("/utilities/import/preview", {
          body: previewForm(file, opts) as unknown as never,
          bodySerializer: asForm,
        })
        .catch((e: unknown) => {
          throw uploadFailure(e);
        });
      return unwrap(res);
    },
  });

/**
 * Writes the sheets' values, or with `dry_run` only says what would change (the Review
 * step). A real import refreshes every year of the page.
 */
export function useImportCommit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: UtilityImportIn) =>
      unwrap(await api.POST("/utilities/import/commit", { body })),
    onSuccess: (_out, body) => {
      if (!body.dry_run)
        void qc.invalidateQueries({ queryKey: utilitiesKeys.all });
    },
  });
}
