import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema";
import { ApiError } from "./errors";

let csrf: string | null = null;
export const setCsrfToken = (t: string | null) => {
  csrf = t;
};
export const getCsrfToken = () => csrf;

const csrfAndErrors: Middleware = {
  onRequest({ request }) {
    if (request.method !== "GET" && request.method !== "HEAD" && csrf) {
      request.headers.set("X-CSRF-Token", csrf);
    }
    return request;
  },
  async onResponse({ response }) {
    if (response.ok) return response;
    let body: {
      type?: string;
      title?: string;
      detail?: string;
      errors?: { field: string; message: string }[];
    } = {};
    try {
      body = await response.clone().json();
    } catch {
      /* not json */
    }
    throw new ApiError(
      response.status,
      (body.type ?? "").split("/").pop() || "error",
      // Not response.statusText: HTTP/2 has none and HTTP/1.1's is English, so a body-less
      // error reads the same either way (errorMessage then says which status came back).
      body.title ?? "",
      body.detail ?? "",
      Array.isArray(body.errors) ? body.errors : [],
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
