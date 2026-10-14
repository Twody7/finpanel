import type { TFunction } from "i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";

/**
 * The largest file the import takes: the backend's importer.MAX_FILE_BYTES (5 MiB). nginx allows
 * a little more on this one route (deploy/nginx/default.conf.template), so anything between is
 * still answered by the API in plain words.
 */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** No HTTP answer came back: the browser couldn't send the whole file. */
export class UploadInterrupted extends Error {
  constructor() {
    super("upload interrupted");
    this.name = "UploadInterrupted";
  }
}

/**
 * A file size as people read it ("6.2 MB" / "6,2 MB"). Not money: a float is fine here. Rounded
 * up, so a refused file never reads as no larger than the limit (5,242,881 bytes is "5.1 MB").
 */
export function formatMegabytes(bytes: number, locale: string): string {
  // roundingMode is ES2023 Intl; the project's lib is ES2022.
  const options: Intl.NumberFormatOptions & { roundingMode: "ceil" } = {
    style: "unit",
    unit: "megabyte",
    unitDisplay: "short",
    maximumFractionDigits: 1,
    roundingMode: "ceil",
  };
  return new Intl.NumberFormat(locale, options).format(bytes / (1024 * 1024));
}

/** The file chosen is over the limit: refused before uploading, with its size. */
export function tooLargeMessage(
  t: TFunction,
  locale: string,
  size: number,
): string {
  return t("expenses.import.tooLarge", {
    size: formatMegabytes(size, locale),
    max: formatMegabytes(MAX_IMPORT_BYTES, locale),
  });
}

/**
 * The whole file never arrived: the browser gave up (no HTTP answer), or nginx stopped waiting for
 * the rest of the body and answered 408 itself (client_body_timeout).
 */
const unfinished = (e: unknown) =>
  e instanceof UploadInterrupted || (isApiError(e) && e.status === 408);

/**
 * The upload didn't get through (unfinished, or a server's own 413): the message asks the person
 * to choose the file again, so it belongs under a fresh input on the upload step.
 */
export const asksToChooseAgain = (e: unknown) =>
  unfinished(e) || (isApiError(e) && e.status === 413);

/** The upload step's message for a failed preview. */
export function importErrorMessage(
  e: unknown,
  t: TFunction,
  locale: string,
): string {
  if (!asksToChooseAgain(e)) return errorMessage(e, t);
  if (unfinished(e)) return t("expenses.import.interrupted");
  // A server's own refusal (a proxy in front, or an older nginx): the browser already refuses
  // anything over the limit, so this file is within it and the server's limit is lower.
  return t("expenses.import.serverTooLarge", {
    max: formatMegabytes(MAX_IMPORT_BYTES, locale),
  });
}
