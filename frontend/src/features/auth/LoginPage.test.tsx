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
  // Regression: the guard used to bounce back to /login on the first attempt. Visiting a
  // protected page first leaves "no session" in the cache, and on /login nothing observes that
  // query, so an invalidate that only refetches *active* queries resolved at once with the
  // stale null still cached; the guard then mounted, saw null and redirected before the
  // background refetch landed. The second attempt "worked" because that refetch had since
  // completed. Hence: no observer in this test, and the cache pre-seeded like the guard leaves it.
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
  const page = (probe: boolean) => (
    <TestProviders navigate={navigate} queryClient={queryClient}>
      {probe ? <SessionProbe /> : null}
      <LoginPage />
    </TestProviders>
  );
  // Prime the cache with "no session" the way the guard on a protected page does, then
  // unmount the observer: on /login (rendered outside the Layout) nothing watches the query.
  const { rerender } = render(page(true));
  await vi.waitFor(() =>
    expect(screen.getByTestId("session-state")).toHaveTextContent("anonymous"),
  );
  rerender(page(false));
  expect(screen.queryByTestId("session-state")).toBeNull();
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

test("points at the setup wizard when the instance has no login", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: true, setup_completed: false }),
    ),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", {
      name: /create it in the setup wizard/i,
    }),
  );
  expect(navigate).toHaveBeenCalledWith({ to: "/setup" });
});
