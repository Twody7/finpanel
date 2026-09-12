import { api, setCsrfToken } from "./client";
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
