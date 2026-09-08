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
