import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { LoginPage } from "./LoginPage";
import { useSession } from "./useSession";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

test("shows error on bad credentials and TOTP step when required", async () => {
  server.use(
    http.post("/api/v1/auth/login", async ({ request }) => {
      const body = (await request.json()) as { password: string };
      return body.password === "bad"
        ? problem(401, "unauthorized", "Invalid username or password")
        : HttpResponse.json({ status: "totp_required" });
    }),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "bad");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(
    await screen.findByText(/invalid username or password/i),
  ).toBeInTheDocument();
  await user.clear(screen.getByLabelText(/^password/i));
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(
    await screen.findByLabelText(/authentication code/i),
  ).toBeInTheDocument();
});

test("a successful login resolves only after the session query has been refetched", async () => {
  // Regression: the guard used to bounce back to /login because navigation happened while the
  // session refetch was still in flight and the cached value was still "no session".
  let loggedIn = false;
  server.use(
    http.post("/api/v1/auth/login", () => {
      loggedIn = true;
      return HttpResponse.json({ status: "ok" });
    }),
    http.get("/api/v1/auth/session", () =>
      loggedIn
        ? HttpResponse.json({
            user: {
              id: "1",
              username: "dave",
              totp_enabled: false,
              setup_completed: true,
            },
            csrf_token: "t",
          })
        : problem(401, "unauthorized"),
    ),
  );
  const navigate = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <TestProviders navigate={navigate} queryClient={queryClient}>
      <SessionProbe />
      <LoginPage />
    </TestProviders>,
  );
  // Prime the cache with "no session", as visiting a protected page first would.
  await vi.waitFor(() =>
    expect(screen.getByTestId("session-state")).toHaveTextContent("anonymous"),
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "dave");
  await user.type(
    screen.getByLabelText(/^password/i),
    "Correct-horse-battery-2026",
  );
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/" }));
  // By the time we navigate, the cache must already hold the user.
  expect(queryClient.getQueryData(["session"])).toMatchObject({
    user: { username: "dave" },
  });
});

function SessionProbe() {
  const { data } = useSession();
  return (
    <span data-testid="session-state">
      {data === null ? "anonymous" : data ? "user" : "loading"}
    </span>
  );
}
