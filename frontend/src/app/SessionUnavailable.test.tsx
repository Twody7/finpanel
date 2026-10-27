import { render, screen } from "@testing-library/react";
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
    totp_enabled: false,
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
  ["a 500", () => HttpResponse.json({ title: "boom" }, { status: 500 })],
  ["no answer", () => HttpResponse.error()],
])(
  "%s says finpanel couldn't be reached, and Try again recovers",
  async (_, fail) => {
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
      name: "Couldn't reach finpanel",
    });
    expect(heading).toHaveFocus();
    expect(screen.queryByText("shell")).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("secret")).toBeInTheDocument();
  },
);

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
});

test("setup says why when its own status can't be read", async () => {
  server.use(http.get("/api/v1/setup/status", () => HttpResponse.error()));
  render(
    <TestProviders>
      <SetupWizard />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Couldn't reach finpanel" }),
  ).toBeInTheDocument();
});
