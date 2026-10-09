import { isApiError } from "@/shared/api/errors";

// `ApiError.type` is the last segment of the problem type URL (see shared/api/client.ts).

/**
 * Enable Banking refused the callback address finpanel sent it (409, problem type
 * `redirect-not-allowed`). Recognised by type so the UI never parses prose.
 */
export const isRedirectNotAllowed = (e: unknown): boolean =>
  isApiError(e) && e.type === "redirect-not-allowed";

/** Enable Banking refused the request for another application-configuration reason. */
export const isProviderMisconfigured = (e: unknown): boolean =>
  isApiError(e) && e.type === "provider-misconfigured";
