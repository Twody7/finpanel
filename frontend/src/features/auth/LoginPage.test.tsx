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

test("a rejected TOTP code keeps the user on the code step", async () => {
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json({ status: "totp_required" }),
    ),
    http.post("/api/v1/auth/totp", () =>
      problem(400, "invalid_code", "That code is not valid"),
    ),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  const code = await screen.findByLabelText(/authentication code/i);
  await user.type(code, "000000");
  await user.click(screen.getByRole("button", { name: /verify/i }));
  expect(
    await screen.findByText(/that code is not valid/i),
  ).toBeInTheDocument();
  // Still on the code step, with the field cleared and focused.
  expect(screen.getByLabelText(/authentication code/i)).toHaveValue("");
  expect(screen.getByLabelText(/authentication code/i)).toHaveFocus();
  expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();
});

test("an expired pre-auth window sends the user back to the password step", async () => {
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json({ status: "totp_required" }),
    ),
    http.post("/api/v1/auth/totp", () => problem(401, "unauthorized")),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  await user.type(
    await screen.findByLabelText(/authentication code/i),
    "000000",
  );
  await user.click(screen.getByRole("button", { name: /verify/i }));
  expect(
    await screen.findByText(/your sign-in timed out/i),
  ).toBeInTheDocument();
  expect(screen.getByLabelText(/^password/i)).toBeInTheDocument();
});

test("links to the setup wizard when the instance has no login", async () => {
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
  // A move to another page: a real, underlined link.
  const create = await screen.findByRole("link", {
    name: /create it in the setup wizard/i,
  });
  expect(create).toHaveAttribute("href", "/setup");
  expect(create).toHaveClass("link");
  await user.click(create);
  expect(navigate).toHaveBeenCalledWith({ to: "/setup" });
});

test("the code step offers a way back to sign in as someone else", async () => {
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json({ status: "totp_required" }),
    ),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  await screen.findByLabelText(/authentication code/i);
  // Without this the only way out was waiting for the pre-auth window to expire.
  const other = screen.getByRole("button", {
    name: /use a different account/i,
  });
  // An action, so a full-width bordered button under Verify, not bare text.
  expect(other).toHaveClass("border-border-strong", "w-full");
  await user.click(other);
  expect(screen.getByLabelText(/username/i)).toHaveValue("");
  expect(screen.getByLabelText(/^password/i)).toHaveValue("");
  expect(
    screen.queryByLabelText(/authentication code/i),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText(/username/i)).toHaveFocus();
});

test("shows the animated logo large, and the code step does not remount it", async () => {
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json({ status: "totp_required" }),
    ),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const logo = screen.getByRole("img", { name: "finpanel" });
  expect(logo).toHaveClass(
    "h-24",
    "sm:h-28",
    "lg:h-36",
    "3xl:h-44",
    "mb-8",
    "sm:mb-10",
    "3xl:mb-12",
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "pw");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  await screen.findByLabelText(/authentication code/i);
  expect(screen.getByRole("img", { name: "finpanel" })).toBe(logo);
  expect(logo).toHaveClass("animated-logo--loop");
});

test("an error with no message still says which HTTP status came back", async () => {
  // A proxy's own page: no problem body, so neither detail nor title to show.
  server.use(
    http.post("/api/v1/auth/login", () => new Response(null, { status: 502 })),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Something went wrong \(HTTP 502\)\. Try again\./,
  );
});

test("a code rejected with no message still says which HTTP status came back", async () => {
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json({ status: "totp_required" }),
    ),
    http.post("/api/v1/auth/totp", () => new Response(null, { status: 400 })),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  await user.type(
    await screen.findByLabelText(/authentication code/i),
    "000000",
  );
  await user.click(screen.getByRole("button", { name: /verify/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Something went wrong \(HTTP 400\)\. Try again\./,
  );
  expect(screen.getByLabelText(/authentication code/i)).toHaveFocus();
});
