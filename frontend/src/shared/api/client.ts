import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema";
import { ApiError } from "./errors";

let csrf: string | null = null;
export const setCsrfToken = (t: string | null) => {
  csrf = t;
};
export const getCsrfToken = () => csrf;

/** RFC 9457's own members, and `errors`, which ApiError carries by name. */
const PROBLEM_MEMBERS = new Set([
  "type",
  "title",
  "status",
  "detail",
  "instance",
  "errors",
]);

/** Retry-After as seconds from now: its delta-seconds form, or an HTTP date. */
function retryAfterSeconds(value: string | null): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const at = Date.parse(value);
  return Number.isNaN(at)
    ? null
    : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

type ProblemBody = {
  type?: unknown;
  title?: unknown;
  detail?: unknown;
  errors?: unknown;
  [member: string]: unknown;
};

/**
 * An error response as an ApiError: an RFC 9457 problem's members, its extensions kept apart,
 * and Retry-After in seconds. A body that isn't a JSON object (nginx's own HTML pages, an
 * empty 502) still gives an ApiError with its status. Shared by this client and the restore
 * upload, which needs XMLHttpRequest for its progress.
 */
export function problemToApiError(
  status: number,
  body: unknown,
  retryAfter: string | null = null,
): ApiError {
  const problem: ProblemBody =
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? (body as ProblemBody)
      : {};
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const extensions = Object.fromEntries(
    Object.entries(problem).filter(([k]) => !PROBLEM_MEMBERS.has(k)),
  );
  return new ApiError(
    status,
    text(problem.type).split("/").pop() || "error",
    // Not response.statusText: HTTP/2 has none and HTTP/1.1's is English, so a body-less
    // error reads the same either way (errorMessage then says which status came back).
    text(problem.title),
    text(problem.detail),
    Array.isArray(problem.errors)
      ? (problem.errors as { field: string; message: string }[])
      : [],
    extensions,
    retryAfterSeconds(retryAfter),
  );
}

const csrfAndErrors: Middleware = {
  onRequest({ request }) {
    if (request.method !== "GET" && request.method !== "HEAD" && csrf) {
      request.headers.set("X-CSRF-Token", csrf);
    }
    return request;
  },
  async onResponse({ response }) {
    if (response.ok) return response;
    let body: unknown = null;
    try {
      body = await response.clone().json();
    } catch {
      /* not json */
    }
    throw problemToApiError(
      response.status,
      body,
      response.headers.get("Retry-After"),
    );
  },
};

// Node's fetch requires an absolute URL, so resolve the "/api/v1" base against the
// current origin when one is available (real browsers and jsdom both expose `location`);
// this keeps requests same-origin (routed through the dev-server/reverse-proxy) rather
// than hardcoding a host.
const baseUrl =
  typeof location !== "undefined"
    ? new URL("/api/v1", location.origin).toString()
    : "/api/v1";

export const api = createClient<paths>({
  baseUrl,
  credentials: "include",
  // openapi-fetch resolves its `fetch` option once, at createClient() time. Dereferencing
  // globalThis.fetch lazily on every call (instead of letting it capture the reference
  // eagerly) means test tools that patch global fetch after this module loads - MSW's
  // server.listen(), in particular - still intercept requests made through this client.
  fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
});
api.use(csrfAndErrors);

/** openapi-fetch returns {data,error}; with the middleware above errors already throw, so unwrap data. */
export function unwrap<T>(r: { data?: T }): T {
  if (r.data === undefined) throw new Error("empty response");
  return r.data;
}
