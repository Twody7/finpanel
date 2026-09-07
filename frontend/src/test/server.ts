import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";

export const problem = (status: number, type: string, detail = "") =>
  HttpResponse.json(
    {
      type: `https://finpanel.dev/problems/${type}`,
      title: type,
      status,
      detail,
    },
    { status },
  );

export const handlers = [
  http.get("/api/v1/setup/status", () =>
    HttpResponse.json({ needs_bootstrap: false, setup_completed: true }),
  ),
  http.get("/api/v1/auth/session", () => problem(401, "unauthorized")),
];
export const server = setupServer(...handlers);
export { http, HttpResponse };
