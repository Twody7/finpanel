import type { TFunction } from "i18next";
import { isApiError } from "./errors";

/** A user-facing message for a caught error: the API's detail/title for an ApiError, or a generic fallback. */
export function errorMessage(e: unknown, t: TFunction): string {
  if (isApiError(e)) return e.detail || e.title;
  return t("common.error");
}
