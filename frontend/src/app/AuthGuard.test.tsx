import { render, screen } from "@testing-library/react";
import { AuthGuard } from "./AuthGuard";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

test("redirects to /setup when setup is incomplete", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: false,
          setup_completed: false,
        },
        csrf_token: "t",
      }),
    ),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <AuthGuard pathname="/expenses">
        <p>secret</p>
      </AuthGuard>
    </TestProviders>,
  );
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({ to: "/setup" }),
  );
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
});

test("redirects to /login without a session", async () => {
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <AuthGuard pathname="/">
        <p>secret</p>
      </AuthGuard>
    </TestProviders>,
  );
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({ to: "/login" }),
  );
});

test("renders nothing of its own when the session query fails: SessionGate, above the shell, says why", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({ detail: "boom" }, { status: 500 }),
    ),
  );
  const navigate = vi.fn();
  const { container } = render(
    <TestProviders navigate={navigate}>
      <AuthGuard pathname="/">
        <p>secret</p>
      </AuthGuard>
    </TestProviders>,
  );
  await new Promise((r) => setTimeout(r, 200));
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
  expect(container.querySelector("main")).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
});

test("redirects to /setup on a fresh, un-bootstrapped instance with no session", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: true, setup_completed: false }),
    ),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <AuthGuard pathname="/">
        <p>secret</p>
      </AuthGuard>
    </TestProviders>,
  );
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({ to: "/setup" }),
  );
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
});

test("a session whose first sign-in ran out is signed out and lands on sign-in with the expired note", async () => {
  let loggedOut = false;
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/sign-in-expired",
          title: "Sign-in not finished in time",
          status: 401,
          detail: "",
        },
        { status: 401 },
      ),
    ),
    http.post("/api/v1/auth/logout", () => {
      loggedOut = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <AuthGuard pathname="/">
        <p>secret</p>
      </AuthGuard>
    </TestProviders>,
  );
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({
      to: "/login",
      search: { expired: 1 },
    }),
  );
  expect(loggedOut).toBe(true);
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
});
