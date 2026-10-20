import {
  api,
  getCsrfToken,
  problemToApiError,
  unwrap,
} from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import type { components } from "@/shared/api/schema";

export type RestoreResult = components["schemas"]["RestoreOut"];
export type RestorePath = "/backup/restore" | "/setup/restore";

/**
 * The upload finished, then the answer never came: the connection dropped, or the proxy gave
 * up (a 502/504 page with no problem in it). The restore may have gone through, so a retry
 * would only meet "a restore is already running", or restore twice: the restarting page's
 * `check` state finds out how it ended.
 */
export class RestoreLost extends Error {
  constructor() {
    super("The restore's answer was lost after the upload finished.");
    this.name = "RestoreLost";
  }
}

/**
 * The api process answering now (`GET /ready`'s `boot_id`). Read right before a restore is
 * sent: once it changes, finpanel has restarted. Rejects when nothing answers, and with an
 * AbortError when `signal` aborts (the person cancelled before anything was sent).
 */
export async function readyBoot(signal?: AbortSignal): Promise<string> {
  return unwrap(await api.GET("/ready", { cache: "no-store", signal })).boot_id;
}

type Options = {
  /** The setup route's token, sent as `X-Setup-Token` (trimmed). */
  setupToken?: string;
  /** Aborting stops the upload; the promise rejects with an AbortError. */
  signal?: AbortSignal;
  on: {
    /** Bytes of the request body sent so far, of its total. */
    progress: (loaded: number, total: number) => void;
    /** The last byte is out: the server now checks and restores, for up to 10 minutes. */
    uploaded: () => void;
  };
};

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null; // nginx's own 413 and 502 pages are HTML
  }
};

/**
 * The restore POST, through XMLHttpRequest because fetch can't report upload progress. It
 * sends the session cookie and the CSRF token as the API client does. Rejects with:
 * - an ApiError for a problem answer (a 429's Retry-After in `retryAfter`);
 * - RestoreLost when the request fails after `uploaded` fired;
 * - ApiError(0, "network") when it fails before that: nothing was restored;
 * - a DOMException named AbortError when `signal` aborts it before the upload ended (after,
 *   it is RestoreLost).
 */
export function uploadRestore(
  path: RestorePath,
  form: FormData,
  opts: Options,
): Promise<RestoreResult> {
  return new Promise((resolve, reject) => {
    const abortError = () =>
      new DOMException("The upload was stopped.", "AbortError");
    if (opts.signal?.aborted) {
      reject(abortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    let sent = false;
    xhr.open("POST", new URL(`/api/v1${path}`, location.origin).toString());
    xhr.withCredentials = true;
    const csrf = getCsrfToken();
    if (csrf) xhr.setRequestHeader("X-CSRF-Token", csrf);
    if (opts.setupToken !== undefined)
      xhr.setRequestHeader("X-Setup-Token", opts.setupToken.trim());
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.on.progress(e.loaded, e.total);
    };
    xhr.upload.onload = () => {
      sent = true;
      opts.on.uploaded();
    };
    xhr.onload = () => {
      const body = parse(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as RestoreResult);
        return;
      }
      if (body === null && (xhr.status === 502 || xhr.status === 504)) {
        reject(sent ? new RestoreLost() : new ApiError(0, "network", "", ""));
        return;
      }
      reject(
        problemToApiError(
          xhr.status,
          body,
          xhr.getResponseHeader("Retry-After"),
        ),
      );
    };
    xhr.onerror = () =>
      reject(sent ? new RestoreLost() : new ApiError(0, "network", "", ""));
    // Once the last byte is out the server has the whole backup and restores it whether or
    // not anyone waits: an abort then only loses the answer.
    xhr.onabort = () => reject(sent ? new RestoreLost() : abortError());
    opts.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}
