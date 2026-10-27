import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

test("shows a retry state, not children, when the session query fails", async () => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return attempts === 1
        ? HttpResponse.json({ detail: "boom" }, { status: 500 })
        : HttpResponse.json({
            user: {
              id: "1",
              username: "dave",
              totp_enabled: false,
              setup_completed: true,
            },
            csrf_token: "t",
          });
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
  expect(
    await screen.findByText(/couldn't reach finpanel/i),
  ).toBeInTheDocument();
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
  expect(navigate).not.toHaveBeenCalled();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("secret")).toBeInTheDocument();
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
