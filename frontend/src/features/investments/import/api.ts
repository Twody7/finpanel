import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { childrenKeys } from "@/features/children/api";
import {
  asksToChooseAgain,
  formatMegabytes,
  MAX_IMPORT_BYTES,
  UploadInterrupted,
} from "@/features/expenses/import/uploadErrors";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import type { components } from "@/shared/api/schema";
import { refreshAfterEntry } from "../api";
import { followPricesRun } from "../useRefreshPrices";

type S = components["schemas"];
export type Broker = S["BrokerImportPreviewOut"]["broker"];
export type ImportPreview = S["BrokerImportPreviewOut"];
export type ImportPosition = S["BrokerImportPositionOut"];
export type ImportLot = S["BrokerImportLotOut"];
export type ImportCommit = S["BrokerImportCommitIn"];
export type ImportResult = S["BrokerImportCommitOut"];

/** The files a broker's preview takes, by the form field the API reads them from. */
export type ImportFiles =
  | { broker: "xtb"; file: File }
  | { broker: "degiro"; portfolio: File; transactions: File };

/** Each file the API takes is at most 5 MiB (the backend's statement.MAX_FILE_BYTES). */
export const MAX_FILE_BYTES = MAX_IMPORT_BYTES;

/**
 * Reads the broker's export into what the review shows; writes nothing. The browser sets the
 * multipart boundary (openapi-fetch sends FormData as it is). `signal` lets Cancel stop it.
 */
export async function previewImport(
  files: ImportFiles,
  accountId: string | null,
  signal?: AbortSignal,
): Promise<ImportPreview> {
  const form = new FormData();
  if (files.broker === "xtb") form.append("file", files.file);
  else {
    form.append("portfolio", files.portfolio);
    form.append("transactions", files.transactions);
  }
  if (accountId) form.append("account_id", accountId);
  const path =
    files.broker === "xtb"
      ? ("/investments/imports/xtb/preview" as const)
      : ("/investments/imports/degiro/preview" as const);
  const res = await api
    .POST(path, {
      body: form as unknown as never,
      bodySerializer: (b: unknown) => b as FormData,
      signal,
    })
    .catch((e: unknown) => {
      // No HTTP answer: the browser couldn't send the files (an ApiError is an answer). An
      // abort is the person's Cancel, passed on as it is.
      if (e instanceof DOMException && e.name === "AbortError") throw e;
      throw e instanceof TypeError ? new UploadInterrupted() : e;
    });
  return unwrap(res);
}

/** A refused preview, in the words the first screen shows under the files. */
export function previewErrorMessage(e: unknown, t: TFunction) {
  if (!asksToChooseAgain(e)) return errorMessage(e, t);
  if (isApiError(e) && e.status === 413)
    return t("investments.import.errors.serverTooLarge");
  return t("expenses.import.interrupted");
}

/** "The file is 6.2 MB: the import takes up to 5 MB." */
export const tooLargeMessage = (t: TFunction, locale: string, size: number) =>
  t("investments.import.errors.tooLarge", {
    size: formatMegabytes(size, locale),
  });

/**
 * Saves the reviewed import in one go, the new account included. Afterwards every figure an
 * entry can move is read again (the overviews, every owner's, the entries and the accounts'
 * cash), and the children's counts; the page's ↻ follows the prices the commit queued.
 */
export function useCommitImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: ImportCommit) =>
      unwrap(await api.POST("/investments/imports/commit", { body })),
    onSuccess: (out) => {
      // The ↻ in the page's header follows the price refresh the commit queued.
      if (out.prices_run) followPricesRun(qc, out.prices_run);
      return Promise.all([
        refreshAfterEntry(qc),
        qc.invalidateQueries({ queryKey: childrenKeys.all }),
      ]);
    },
  });
}
