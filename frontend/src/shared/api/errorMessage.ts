import type { TFunction } from "i18next";
import { isApiError } from "./errors";

/**
 * A user-facing message for a caught error: the API's detail/title for an ApiError, or a generic
 * fallback. An error with neither (nginx's own 4xx, a plain-text 500) still says which HTTP status
 * came back: the client never uses the HTTP reason phrase as a title, so that title is empty.
 */
export function errorMessage(e: unknown, t: TFunction): string {
  if (isApiError(e))
    return e.detail || e.title || t("common.errorStatus", { status: e.status });
  return t("common.error");
}
