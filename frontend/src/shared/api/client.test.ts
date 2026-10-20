import { api, problemToApiError, setCsrfToken } from "./client";
import { ApiError } from "./errors";
import { server, http, HttpResponse } from "@/test/server";

test("adds CSRF header to mutations only", async () => {
  let seenGet = "",
    seenPost = "";
  server.use(
    http.get("/api/v1/household", ({ request }) => {
      seenGet = request.headers.get("x-csrf-token") ?? "";
      return HttpResponse.json({});
    }),
    http.post("/api/v1/setup/complete", ({ request }) => {
      seenPost = request.headers.get("x-csrf-token") ?? "";
      return HttpResponse.json({});
    }),
  );
  setCsrfToken("tok");
  await api.GET("/household");
  await api.POST("/setup/complete");
  expect(seenGet).toBe("");
  expect(seenPost).toBe("tok");
});

test("non-2xx becomes ApiError with problem details", async () => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/not-found",
          title: "Not found",
          status: 404,
          detail: "gone",
        },
        { status: 404 },
      ),
    ),
  );
  await expect(api.GET("/household")).rejects.toMatchObject<Partial<ApiError>>({
    status: 404,
    type: "not-found",
    detail: "gone",
  });
});

test("a problem's extension members are kept apart from its standard ones", async () => {
  server.use(
    http.post("/api/v1/auth/totp", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/account-locked",
          title: "Account locked",
          status: 423,
          detail: "Too many failed attempts. Try again later.",
          instance: "/api/v1/auth/totp",
          request_id: "r1",
          locked_until: "2026-10-19T21:44:00+00:00",
        },
        { status: 423 },
      ),
    ),
  );
  await expect(
    api.POST("/auth/totp", { body: { code: "000000" } }),
  ).rejects.toMatchObject<Partial<ApiError>>({
    status: 423,
    type: "account-locked",
    extensions: {
      request_id: "r1",
      locked_until: "2026-10-19T21:44:00+00:00",
    },
  });
});

test("non-2xx with no type falls back to 'error'", async () => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({ status: 500 }, { status: 500 }),
    ),
  );
  await expect(api.GET("/household")).rejects.toMatchObject<Partial<ApiError>>({
    status: 500,
    type: "error",
  });
});

test("field-level errors from a 422 are exposed on ApiError", async () => {
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/validation-error",
          title: "Invalid request",
          status: 422,
          detail: "username: too short",
          errors: [{ field: "username", message: "too short" }],
        },
        { status: 422 },
      ),
    ),
  );
  await expect(
    api.POST("/auth/login", { body: { username: "ab", password: "x" } }),
  ).rejects.toMatchObject<Partial<ApiError>>({
    status: 422,
    errors: [{ field: "username", message: "too short" }],
  });
});

test("a non-JSON error carries no title, whatever reason phrase HTTP/1.1 sent", async () => {
  // nginx's own HTML page. Over HTTP/2 there is no reason phrase; over HTTP/1.1 there is, in
  // English. Leaving it out makes both read the same: errorMessage's "HTTP <status>" copy.
  server.use(
    http.get(
      "/api/v1/household",
      () =>
        new Response("<html>Bad Gateway</html>", {
          status: 502,
          statusText: "Bad Gateway",
          headers: { "Content-Type": "text/html" },
        }),
    ),
  );
  await expect(api.GET("/household")).rejects.toMatchObject<Partial<ApiError>>({
    status: 502,
    type: "error",
    title: "",
    detail: "",
  });
});

test("a Retry-After in seconds rides on the ApiError; none reads as null", async () => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json(
        { title: "Too many requests", status: 429, detail: "Slow down" },
        { status: 429, headers: { "Retry-After": "30" } },
      ),
    ),
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ title: "Bad gateway" }, { status: 502 }),
    ),
  );
  await expect(api.GET("/household")).rejects.toMatchObject<Partial<ApiError>>({
    status: 429,
    retryAfter: 30,
  });
  await expect(api.GET("/setup/status")).rejects.toMatchObject<
    Partial<ApiError>
  >({ status: 502, retryAfter: null });
});

test("problemToApiError reads a problem body the way the client does, for callers outside it", () => {
  const err = problemToApiError(
    409,
    {
      type: "https://finpanel.dev/problems/conflict",
      title: "Conflict",
      status: 409,
      detail: "A restore is already running.",
      instance: "/x",
      errors: [{ field: "key", message: "bad" }],
      reason: "running",
    },
    "120",
  );
  expect(err).toBeInstanceOf(ApiError);
  expect(err.status).toBe(409);
  expect(err.type).toBe("conflict");
  expect(err.detail).toBe("A restore is already running.");
  expect(err.errors).toEqual([{ field: "key", message: "bad" }]);
  expect(err.extensions).toEqual({ reason: "running" });
  expect(err.retryAfter).toBe(120);
  // nginx's HTML pages, or nothing at all: still an ApiError with the status.
  const bare = problemToApiError(502, "<html>Bad Gateway</html>");
  expect(bare.type).toBe("error");
  expect(bare.title).toBe("");
  expect(bare.extensions).toEqual({});
  expect(bare.retryAfter).toBeNull();
});
