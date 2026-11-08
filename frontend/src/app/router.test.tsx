import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { routeTree } from "./router";

test("the shell is mounted once: moving between pages keeps the same sidebar", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: true,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/plan"] }),
  });
  render(
    <TestProviders>
      <RouterProvider router={router} />
    </TestProviders>,
  );
  const nav = await screen.findByRole("navigation", { name: /main/i });
  await userEvent
    .setup()
    .click(screen.getByRole("link", { name: "Investments" }));
  expect(
    await screen.findByRole("link", { name: "Investments", current: "page" }),
  ).toBeInTheDocument();
  // Each page used to render its own shell, so navigating rebuilt the sidebar (collapsed,
  // under a pointer still hovering it). The same element proves it survived.
  expect(screen.getByRole("navigation", { name: /main/i })).toBe(nav);
});

test("the old /transfers address lands on the Monthly plan", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: true,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/transfers"] }),
  });
  render(
    <TestProviders>
      <RouterProvider router={router} />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: /monthly plan/i, level: 1 }),
  ).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/plan");
});

test("the restarting page needs no session, and lands on sign-in with the restored note", async () => {
  // The default session answer is 401: after a restore the old session is gone.
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: ["/restarting?state=restarting&boot=b0&via=admin"],
    }),
  });
  render(
    <TestProviders>
      <RouterProvider router={router} />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", {
      level: 1,
      name: "finpanel is restarting with your restored data",
    }),
  ).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/restarting");
  await router.navigate({ to: "/login", search: { restored: 1 } });
  expect(
    await screen.findByText(
      "Backup restored. Sign in as you did on the finpanel it came from.",
    ),
  ).toBeInTheDocument();
  expect(router.state.location.searchStr).toBe("?restored=1");
  expect(document.title).toBe("Sign in — finpanel");
});

test("an unknown restarting state reads as check", async () => {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: ["/restarting?state=bogus&boot=b0"],
    }),
  });
  render(
    <TestProviders>
      <RouterProvider router={router} />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", {
      level: 1,
      name: "Checking on your restore",
    }),
  ).toBeInTheDocument();
});

test("a refused Kraken key's notice lands on the Integrations tab with its Replace key form open and focused", async () => {
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          username: "dave",
          totp_enabled: true,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    http.get("/api/v1/banking/banks", () => HttpResponse.json([])),
    // The Kraken card follows Enable Banking's on the Integrations tab.
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "enable_banking.app_id",
          type: "string",
          is_secret: false,
          group: "enable_banking",
          label_key: "settings.eb.app_id",
          is_set: false,
          hint: null,
          value: null,
        },
        {
          key: "enable_banking.private_key",
          type: "pem",
          is_secret: true,
          group: "enable_banking",
          label_key: "settings.eb.private_key",
          is_set: false,
          hint: null,
          value: null,
        },
      ]),
    ),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([
        {
          id: "k1",
          kind: "exchange",
          connection_id: null,
          aspsp_name: null,
          connection_status: "failed",
          display_name: "Kraken",
          provider_name: "Kraken",
          product: null,
          iban_tail: null,
          currency: "EUR",
          manual_kind: null,
          in_expenses: true,
          owner_child_id: null,
          sync_interval_hours: 6,
          history_days: 90,
          last_synced_at: "2026-10-28T10:00:00Z",
          last_sync_status: "credentials",
          last_sync_error: "Kraken refused the key.",
          archived_at: null,
          transaction_count: 0,
          balance: null,
        },
      ]),
    ),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/plan"] }),
  });
  render(
    // The app's links navigate through the router itself, search params included.
    <TestProviders navigate={(opts) => void router.navigate(opts as never)}>
      <RouterProvider router={router} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /^Notifications, 1 new/ }),
  );
  await user.click(
    await screen.findByRole("link", {
      name: "Kraken refused the key for Kraken",
    }),
  );
  // The lazy Admin page, its settings and the accounts all load first.
  const form = await screen.findByRole(
    "form",
    { name: "Replace key for Kraken" },
    { timeout: 4000 },
  );
  expect(router.state.location.pathname).toBe("/admin/integrations");
  await waitFor(() =>
    expect(within(form).getByLabelText("API key")).toHaveFocus(),
  );
  // The link's param is used once, then left.
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("replaceKey"),
  );
});

const unfinished = (setupCompleted: boolean, temporary = true) =>
  http.get("/api/v1/auth/session", () =>
    HttpResponse.json({
      user: {
        id: "1",
        username: "pat",
        totp_enabled: false,
        setup_completed: setupCompleted,
        must_change_password: temporary,
      },
      csrf_token: "t",
    }),
  );

test("a session that hasn't finished signing in gets its screens on any page, without the shell", async () => {
  server.use(unfinished(true));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/plan"] }),
  });
  render(
    <TestProviders>
      <RouterProvider router={router} />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", {
      name: "Choose your password",
      level: 1,
    }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("navigation", { name: /main/i })).toBeNull();
  expect(screen.getAllByRole("main")).toHaveLength(1);
});

test("on /setup once setup is completed too, and for a temporary password while setup runs; the first account's 2FA is the wizard's", async () => {
  server.use(unfinished(true));
  const done = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/setup"] }),
  });
  const { unmount } = render(
    <TestProviders>
      <RouterProvider router={done} />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Choose your password" }),
  ).toBeInTheDocument();
  unmount();

  // While setup runs, a temporary password still can't reach the wizard: it has no step
  // to replace one, and every read past 2FA would be refused until it is replaced.
  server.use(unfinished(false));
  const temporary = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/setup"] }),
  });
  const second = render(
    <TestProviders>
      <RouterProvider router={temporary} />
    </TestProviders>,
  );
  expect(
    await screen.findByRole("heading", { name: "Choose your password" }),
  ).toBeInTheDocument();
  second.unmount();

  // The account that made the household sets up 2FA on the wizard's Account step.
  server.use(unfinished(false, false));
  const running = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/setup"] }),
  });
  render(
    <TestProviders>
      <RouterProvider router={running} />
    </TestProviders>,
  );
  await screen.findByRole("heading", { level: 1 });
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByText("Choose your password")).toBeNull();
  expect(
    screen.queryByRole("heading", {
      name: "Set up two-factor authentication",
      level: 1,
    }),
  ).toBeNull();
});

test("/login?expired=1 says the first sign-in ran out", async () => {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/login?expired=1"] }),
  });
  render(
    <TestProviders>
      <RouterProvider router={router} />
    </TestProviders>,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your first sign-in wasn't finished within 7 days.",
  );
});
