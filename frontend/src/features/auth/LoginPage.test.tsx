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

test("the code step puts the cursor in a new, empty code field", async () => {
  // Regression: both steps render a field first, so the username's input was reused for the
  // code and autoFocus (which only acts when an input is created) never ran: the Sign in
  // button that was clicked went away and focus fell back to the page.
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
  const username = screen.getByLabelText(/username/i);
  await user.type(username, "dave");
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  const code = await screen.findByLabelText(/authentication code/i);
  expect(code).not.toBe(username);
  expect(code).toHaveValue("");
  expect(code).toHaveFocus();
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
              totp_enabled: true,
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

test("an error that is not about the sign-in keeps the user on the code step", async () => {
  // Refused before the server looked at the code (here the rate limit), so the pre-auth
  // window is still open: the person only has to try again.
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json({ status: "totp_required" }),
    ),
    http.post("/api/v1/auth/totp", () =>
      problem(429, "rate-limited", "Slow down"),
    ),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await toCodeStep(user);
  await user.type(screen.getByLabelText(/authentication code/i), "000000");
  await user.click(screen.getByRole("button", { name: /verify/i }));
  expect(await screen.findByText(/slow down/i)).toBeInTheDocument();
  // Still on the code step, with the field cleared and focused.
  expect(screen.getByLabelText(/authentication code/i)).toHaveValue("");
  expect(screen.getByLabelText(/authentication code/i)).toHaveFocus();
  expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();
});

type User = ReturnType<typeof userEvent.setup>;

async function toCodeStep(user: User, username = "dave") {
  await user.type(screen.getByLabelText(/^username/i), username);
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  await screen.findByLabelText(/authentication code/i);
}

async function failCode(response: () => Response) {
  server.use(
    http.post("/api/v1/auth/login", () =>
      HttpResponse.json({ status: "totp_required" }),
    ),
    http.post("/api/v1/auth/totp", response),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await toCodeStep(user);
  await user.type(screen.getByLabelText(/authentication code/i), "000000");
  await user.click(screen.getByRole("button", { name: /verify/i }));
  return user;
}

/** Back at the password step, still knowing who is signing in, ready for the password. */
function expectBackAtPassword() {
  expect(
    screen.queryByLabelText(/authentication code/i),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^username/i)).toHaveValue("dave");
  expect(screen.getByLabelText(/^password/i)).toHaveValue("");
  expect(screen.getByLabelText(/^password/i)).toHaveFocus();
}

const lockedResponse = (until: Date) =>
  HttpResponse.json(
    {
      type: "https://finpanel.dev/problems/account-locked",
      title: "Account locked",
      status: 423,
      detail: "Too many failed attempts. Try again later.",
      locked_until: until.toISOString(),
    },
    { status: 423 },
  );

/** The time alone while the lock ends today; with the day when it ends on another. */
const timeOf = (d: Date) =>
  new Intl.DateTimeFormat(undefined, {
    ...(d.toDateString() === new Date().toDateString()
      ? {}
      : { day: "2-digit", month: "2-digit" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);

/** Later today, whatever the hour the suite runs at. */
const laterToday = () => {
  const d = new Date();
  d.setHours(23, 59, 0, 0);
  return d;
};

test("an expired pre-auth window sends the user back to the password step", async () => {
  await failCode(() =>
    problem(401, "totp-expired", "Your sign-in timed out (server wording)"),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Your sign-in timed out\. Enter your password again\.$/,
  );
  expectBackAtPassword();
});

test("a refused code says so, and how to get the next one accepted", async () => {
  // The bug: every refused code used to read as a time-out.
  await failCode(() => problem(401, "totp-invalid", "server wording"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    /^That code wasn't accepted\. Enter your password again, then use the current code from your authenticator app\. If it keeps failing, check that your phone's time is set automatically, or use a recovery code\.$/,
  );
  expect(alert).not.toHaveTextContent(/timed out/i);
  expectBackAtPassword();
});

test("a 401 of no known type at the code step still reads as a time-out", async () => {
  await failCode(() => problem(401, "unauthorized"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /your sign-in timed out/i,
  );
  expectBackAtPassword();
});

test("a locked account says until when, in the person's locale", async () => {
  const until = laterToday();
  await failCode(() => lockedResponse(until));
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(until);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    `Too many failed attempts. Try again after ${time}.`,
  );
  expectBackAtPassword();
});

test("a lock that ends on another day names the day too", async () => {
  const until = new Date(laterToday().getTime() + 10 * 3_600_000);
  await failCode(() => lockedResponse(until));
  const alert = await screen.findByRole("alert");
  const dayAndTime = new Intl.DateTimeFormat(undefined, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(until);
  expect(alert).toHaveTextContent(
    `Too many failed attempts. Try again after ${dayAndTime}.`,
  );
});

test("while the lock holds, signing in to that account sends nothing and says so", async () => {
  // Every attempt during a lock counts towards the next, longer one: the page it was told
  // about the lock does not send them. Nothing is asked of the server, so nothing leaks.
  const until = new Date(Date.now() + 15 * 60_000);
  const user = await failCode(() => lockedResponse(until));
  await screen.findByRole("alert");
  const logins: string[] = [];
  server.use(
    http.post("/api/v1/auth/login", async ({ request }) => {
      logins.push(((await request.json()) as { username: string }).username);
      return problem(401, "unauthorized", "Invalid username or password");
    }),
  );
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    `Too many failed attempts. Try again after ${timeOf(until)}.`,
  );
  // The same account in other letter cases or with spaces is still that account.
  await user.clear(screen.getByLabelText(/^username/i));
  await user.type(screen.getByLabelText(/^username/i), " Dave ");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    /too many failed attempts/i,
  );
  expect(logins).toEqual([]);
  // Another account is a different matter.
  await user.clear(screen.getByLabelText(/^username/i));
  await user.type(screen.getByLabelText(/^username/i), "erin");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(
    await screen.findByText(/invalid username or password/i),
  ).toBeInTheDocument();
  expect(logins).toEqual(["erin"]);
});

test("once the lock has passed, signing in is sent again", async () => {
  const until = new Date(Date.now() + 300);
  const user = await failCode(() => lockedResponse(until));
  await screen.findByRole("alert");
  let sent = 0;
  server.use(
    http.post("/api/v1/auth/login", () => {
      sent += 1;
      return HttpResponse.json({ status: "totp_required" });
    }),
  );
  await new Promise((r) => setTimeout(r, 400));
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(
    await screen.findByLabelText(/authentication code/i),
  ).toBeInTheDocument();
  expect(sent).toBe(1);
});

test("a lock time that cannot be read still says the account is locked", async () => {
  await failCode(() =>
    HttpResponse.json(
      {
        type: "https://finpanel.dev/problems/account-locked",
        title: "Account locked",
        status: 423,
        detail: "Too many failed attempts. Try again later.",
        locked_until: "not a time",
      },
      { status: 423 },
    ),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Too many failed attempts\. Try again later\.$/,
  );
  expectBackAtPassword();
});

test("a locked answer at the password step reads the same way", async () => {
  const until = new Date(Date.now() + 15 * 60_000);
  server.use(http.post("/api/v1/auth/login", () => lockedResponse(until)));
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
    `Too many failed attempts. Try again after ${timeOf(until)}.`,
  );
});

test("links to the setup, which also restores a backup, when finpanel has no login", async () => {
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
  expect(
    await screen.findByText("This finpanel has no login yet."),
  ).toBeInTheDocument();
  // A move to another page: a real, underlined link. A person on a new machine learns here
  // that the setup also brings a backup back.
  const create = screen.getByRole("link", {
    name: "Set it up, or restore a backup",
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

test("after a restore, sign-in says which login to use", () => {
  const { unmount } = render(
    <TestProviders>
      <LoginPage restored />
    </TestProviders>,
  );
  const note = screen.getByText(
    "Backup restored. Sign in as you did on the finpanel it came from.",
  );
  expect(note.closest("[role='status']")).not.toBeNull();
  // The page that stays until sign-in says it too: the restarting page may pass in seconds.
  expect(note.closest("[role='status']")).toHaveTextContent(
    /stop finpanel there \(docker compose down in its finpanel folder\)/,
  );
  // Its own tab title: after a sign-out or a restore, not the last page's.
  expect(document.title).toBe("Sign in — finpanel");
  unmount();
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  expect(screen.queryByText(/Backup restored/)).toBeNull();
  expect(screen.queryByText(/stop finpanel there/)).toBeNull();
});

const EXPIRED =
  "Your first sign-in wasn't finished within 7 days. Ask someone in your household for a new temporary password.";

test("the intro speaks to anyone in the household, not only whoever ran setup", () => {
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  expect(
    screen.getByText("Use your own username and password."),
  ).toBeInTheDocument();
});

test("a first sign-in not finished within 7 days says so and what to do", async () => {
  server.use(
    http.post("/api/v1/auth/login", () => problem(401, "sign-in-expired")),
  );
  const navigate = vi.fn();
  render(
    <TestProviders navigate={navigate}>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/username/i), "pat");
  await user.type(screen.getByLabelText(/^password/i), "Temp-Password-2026!");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(EXPIRED);
  expect(navigate).not.toHaveBeenCalled();
});

test("arriving from a first sign-in that ran out shows the same note", () => {
  render(
    <TestProviders>
      <LoginPage expired />
    </TestProviders>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(EXPIRED);
});
