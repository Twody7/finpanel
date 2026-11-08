import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { SessionGate } from "./SessionUnavailable";
import { AuthGuard } from "./AuthGuard";
import { SetupWizard } from "@/features/setup/SetupWizard";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const SESSION = {
  user: {
    id: "1",
    username: "dave",
    totp_enabled: true,
    setup_completed: true,
  },
  csrf_token: "t",
};

const tooMany = (retryAfter?: string) =>
  HttpResponse.json(
    { type: "about:blank", title: "Too many requests", status: 429 },
    {
      status: 429,
      headers: retryAfter ? { "Retry-After": retryAfter } : {},
    },
  );

/** The signed-in shell as the router mounts it: the gate above the layout and the guard. */
function Shell() {
  return (
    <SessionGate>
      <nav>shell</nav>
      <AuthGuard pathname="/">
        <p>secret</p>
      </AuthGuard>
    </SessionGate>
  );
}

test("a 429 with Retry-After shows the wait on its own page, then tries again by itself", async () => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return attempts === 1 ? tooMany("1") : HttpResponse.json(SESSION);
    }),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  const heading = await screen.findByRole("heading", {
    level: 1,
    name: "Too many requests",
  });
  // Screen readers land on what happened.
  expect(heading).toHaveFocus();
  expect(screen.getByText("Trying again in 1 s")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  // A page of its own: neither the shell nor the page behind it.
  expect(screen.queryByText("shell")).not.toBeInTheDocument();
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
  expect(
    await screen.findByText("secret", {}, { timeout: 3000 }),
  ).toBeInTheDocument();
  expect(screen.getByText("shell")).toBeInTheDocument();
  expect(attempts).toBe(2);
});

test("a 429 without Retry-After asks for a minute and waits for the button", async () => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return attempts === 1 ? tooMany() : HttpResponse.json(SESSION);
    }),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Too many requests" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Try again in a minute")).toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 1200));
  expect(attempts).toBe(1);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("secret")).toBeInTheDocument();
});

test("a 429 again after the wait starts a new wait", async () => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return attempts === 1 ? tooMany("1") : tooMany("7");
    }),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  expect(await screen.findByText("Trying again in 1 s")).toBeInTheDocument();
  expect(
    await screen.findByText("Trying again in 7 s", {}, { timeout: 3000 }),
  ).toBeInTheDocument();
  expect(attempts).toBe(2);
});

test.each([
  ["no answer", () => HttpResponse.error()],
  ["a 502", () => new HttpResponse(null, { status: 502 })],
  ["a 503", () => new HttpResponse(null, { status: 503 })],
  ["a 504", () => new HttpResponse(null, { status: 504 })],
])("%s reads Can't connect, and Try again recovers", async (_, fail) => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return attempts === 1 ? fail() : HttpResponse.json(SESSION);
    }),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  const heading = await screen.findByRole("heading", {
    level: 1,
    name: "Can't connect",
  });
  expect(heading).toHaveFocus();
  expect(screen.getByText("Check finpanel is running")).toBeInTheDocument();
  expect(document.title).toBe("Can't connect — finpanel");
  expect(screen.queryByText("shell")).not.toBeInTheDocument();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("secret")).toBeInTheDocument();
});

test.each([
  ["a 500", 500],
  ["an unexpected 4xx", 403],
])("%s reads Something went wrong", async (_, status) => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({ title: "boom" }, { status }),
    ),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", {
      level: 1,
      name: "Something went wrong",
    }),
  ).toHaveFocus();
  expect(screen.getByText("Check finpanel's logs")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
});

test.each([
  ["0", "Trying again in 1 s"],
  ["an HTTP date already past", "Trying again in 1 s"],
  ["120", "Trying again in 2 min"],
  ["61", "Trying again in 2 min"],
  ["60", "Trying again in 60 s"],
])("Retry-After %s reads %s", async (retryAfter, line) => {
  const header =
    retryAfter === "an HTTP date already past"
      ? new Date(Date.now() - 60_000).toUTCString()
      : retryAfter;
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return tooMany(header);
    }),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  expect(await screen.findByText(line)).toBeInTheDocument();
  // Never sooner than a second, so a 0 can't turn into a loop.
  await new Promise((r) => setTimeout(r, 300));
  expect(attempts).toBe(1);
});

test("while a retry is in flight: Trying again, and a spinner on the button", async () => {
  let attempts = 0;
  let release: () => void = () => {};
  server.use(
    http.get("/api/v1/auth/session", async () => {
      attempts += 1;
      if (attempts === 1) return tooMany("30");
      await new Promise<void>((r) => {
        release = r;
      });
      return HttpResponse.json(SESSION);
    }),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  const button = await screen.findByRole("button", { name: "Try again" });
  await userEvent.setup().click(button);
  expect(await screen.findByText("Trying again")).toBeInTheDocument();
  expect(screen.queryByText(/Trying again in/)).not.toBeInTheDocument();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button).toBeDisabled();
  release();
  expect(await screen.findByText("secret")).toBeInTheDocument();
});

test("a retry that fails again puts focus back on the heading when it fell to the page", async () => {
  let attempts = 0;
  let release: () => void = () => {};
  server.use(
    http.get("/api/v1/auth/session", async () => {
      attempts += 1;
      if (attempts === 1) return tooMany("30");
      await new Promise<void>((r) => {
        release = r;
      });
      return tooMany("20");
    }),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  const heading = await screen.findByRole("heading", {
    name: "Too many requests",
  });
  // In a browser focus drops to the page when the button it is on turns disabled; jsdom
  // keeps it on the button, so start from the page and press without moving focus.
  heading.blur();
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Trying again")).toBeInTheDocument();
  release();
  expect(await screen.findByText("Trying again in 20 s")).toBeInTheDocument();
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test("focus somewhere else stays there when a retry fails again", async () => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return tooMany(attempts === 1 ? "1" : "20");
    }),
  );
  render(
    <TestProviders>
      <input aria-label="elsewhere" />
      <Shell />
    </TestProviders>,
  );
  expect(await screen.findByText("Trying again in 1 s")).toBeInTheDocument();
  const elsewhere = screen.getByRole("textbox", { name: "elsewhere" });
  elsewhere.focus();
  expect(
    await screen.findByText("Trying again in 20 s", {}, { timeout: 3000 }),
  ).toBeInTheDocument();
  expect(elsewhere).toHaveFocus();
});

test("the timer stops when the page goes", async () => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/auth/session", () => {
      attempts += 1;
      return tooMany("1");
    }),
  );
  const { unmount } = render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  expect(await screen.findByText("Trying again in 1 s")).toBeInTheDocument();
  unmount();
  await new Promise((r) => setTimeout(r, 1500));
  expect(attempts).toBe(1);
});

test("a session check that fails after the page loaded leaves the page as it is", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let fail = false;
  server.use(
    http.get("/api/v1/auth/session", () =>
      fail ? tooMany("30") : HttpResponse.json(SESSION),
    ),
  );
  render(
    <TestProviders queryClient={queryClient}>
      <Shell />
    </TestProviders>,
  );
  expect(await screen.findByText("secret")).toBeInTheDocument();
  fail = true;
  await queryClient.refetchQueries({ queryKey: ["session"] });
  expect(queryClient.getQueryState(["session"])?.status).toBe("error");
  expect(screen.getByText("secret")).toBeInTheDocument();
  expect(screen.queryByText("Too many requests")).not.toBeInTheDocument();
});

test("setup says why it can't load instead of a blank page", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () => tooMany("30")),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { level: 1, name: "Too many requests" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Trying again in 30 s")).toBeInTheDocument();
  expect(document.title).toBe("Too many requests — finpanel");
});

test("setup says why when its own status can't be read, then gives the tab its title back", async () => {
  let attempts = 0;
  server.use(
    http.get("/api/v1/setup/status", () => {
      attempts += 1;
      return attempts === 1
        ? HttpResponse.error()
        : HttpResponse.json({ needs_bootstrap: true, setup_completed: false });
    }),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Can't connect" }),
  ).toBeInTheDocument();
  expect(document.title).toBe("Can't connect — finpanel");
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Try again" }));
  await vi.waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: "Can't connect" }),
    ).not.toBeInTheDocument(),
  );
  await vi.waitFor(() => expect(document.title).toBe("Setup — finpanel"));
});

test("setup's household read failing says so too", async () => {
  server.use(
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false, setup_completed: false }),
    ),
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        ...SESSION,
        user: { ...SESSION.user, setup_completed: false },
      }),
    ),
    http.get("/api/v1/household", () =>
      HttpResponse.json({ title: "nope" }, { status: 403 }),
    ),
  );
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Something went wrong" }),
  ).toBeInTheDocument();
});

test("signed out, the shell never mounts, so its reads never go out, and sign-in opens", async () => {
  const navigate = vi.fn();
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Unauthorized", status: 401 },
        { status: 401 },
      ),
    ),
    http.get("/api/v1/setup/status", () =>
      HttpResponse.json({ needs_bootstrap: false }),
    ),
  );
  render(
    <TestProviders navigate={navigate}>
      <Shell />
    </TestProviders>,
  );
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({ to: "/login" }),
  );
  expect(screen.queryByText("shell")).not.toBeInTheDocument();
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
});

test("while the session is still being read, the shell waits too", async () => {
  let answer: (() => void) | undefined;
  server.use(
    http.get(
      "/api/v1/auth/session",
      () =>
        new Promise((resolve) => {
          answer = () => resolve(HttpResponse.json(SESSION));
        }),
    ),
  );
  render(
    <TestProviders>
      <Shell />
    </TestProviders>,
  );
  await vi.waitFor(() => expect(answer).toBeDefined());
  expect(screen.queryByText("shell")).not.toBeInTheDocument();
  answer?.();
  expect(await screen.findByText("secret")).toBeInTheDocument();
  expect(screen.getByText("shell")).toBeInTheDocument();
});
