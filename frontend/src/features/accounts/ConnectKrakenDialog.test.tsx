import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { delay } from "msw";
import { QueryClient } from "@tanstack/react-query";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsTab } from "./AccountsTab";
import { ConnectKrakenDialog } from "./ConnectKrakenDialog";
import { resetRoleWrites } from "./roleWrites";

afterEach(resetRoleWrites);

// Invented values in Kraken's shapes: never a real key.
const KEY = "TestApiKey0000000000000000000000000000000000000000000000";
const SECRET = "dGVzdC1zZWNyZXQtbm90LWEtcmVhbC1rZXktMDAwMDAwMDAwMA==";

const kraken = {
  id: "k1",
  kind: "exchange",
  connection_id: null,
  aspsp_name: null,
  connection_status: "active",
  display_name: "Kraken",
  provider_name: "Kraken",
  product: null,
  iban_tail: null,
  currency: "EUR",
  manual_kind: null,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 0,
  owner_child_id: null,
  balance: {
    amount: "120.4000",
    currency: "EUR",
    balance_type: "provider",
    reference_date: "2026-10-30",
    source: "provider",
    captured_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  },
};

const queuedRun = (accountId: string) => ({
  id: `run-${accountId}`,
  job_name: "investments.kraken_sync",
  status: "queued",
  created_at: "2026-10-30T12:00:00Z",
  started_at: null,
  finished_at: null,
  error: null,
  metadata: {},
  payload: { account_id: accountId },
});

const conflict = (detail: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    {
      type: "https://finpanel.dev/problems/conflict",
      title: "Conflict",
      status: 409,
      detail,
      ...extra,
    },
    { status: 409 },
  );

const AUTH =
  "Kraken refused the key. Create a key with only Funds › Query ticked and paste both parts again.";
const NO_QUERY_FUNDS =
  "This key can't query funds: tick Funds › Query for it on Kraken (and nothing else), then Connect again.";

/** The Accounts tab over `accounts`, Enable Banking not set up (Kraken doesn't need it). */
function show(accounts: unknown[], path = "/") {
  const list = { current: accounts };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json([])),
    http.get("/api/v1/accounts", () => HttpResponse.json(list.current)),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    // The Connect a bank dialog's list, fetched ahead; nothing here opens it.
    http.get("/api/v1/banking/banks", () => HttpResponse.json([])),
    http.get("/api/v1/jobs/runs/:id", async () => {
      await delay("infinite");
      return HttpResponse.json({});
    }),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders queryClient={queryClient}>
        <AccountsTab />
      </TestProviders>
    ),
  });
  window.history.replaceState(null, "", path);
  const router = createRouter({ routeTree: rootRoute });
  render(<RouterProvider router={router} />);
  return { user: userEvent.setup(), list, router, queryClient };
}

const dialog = () => screen.findByRole("dialog", { name: "Connect Kraken" });
const keyField = () => screen.getByLabelText("API key");
const secretField = () => screen.getByLabelText("Private key");

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  key = KEY,
  secret = SECRET,
) {
  await user.type(keyField(), key);
  await user.type(secretField(), secret);
}

test("Connect Kraken is offered without Enable Banking, beside Add manually", async () => {
  const { user } = show([]);
  const button = await screen.findByRole("button", { name: "Connect Kraken" });
  expect(button).not.toHaveClass("bg-primary");
  await user.click(button);
  const d = await dialog();
  expect(
    within(d).getByText("Read-only: can't trade or withdraw"),
  ).toBeInTheDocument();
  // The guide is open when connecting: a first key is usually still to make.
  expect(
    within(d).getByRole("button", { name: "How to create a key" }),
  ).toHaveAttribute("aria-expanded", "true");
  expect(within(d).getAllByRole("listitem")).toHaveLength(4);
  expect(within(d).getByRole("link", { name: "Full guide" })).toHaveAttribute(
    "href",
    expect.stringMatching(/docs\/guides\/kraken\.md#create-a-read-only-key$/),
  );
  expect(keyField()).toHaveFocus();
});

test("the private key field is a password field and is cleared after Connect", async () => {
  let sent: unknown = null;
  const { user, list } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", async ({ request }) => {
      sent = await request.json();
      list.current = [
        { ...kraken, last_synced_at: null, last_sync_status: null },
      ];
      return HttpResponse.json(
        { account: list.current[0], sync_run: queuedRun("k1") },
        { status: 201 },
      );
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  await dialog();
  expect(secretField()).toHaveAttribute("type", "password");
  expect(keyField()).toHaveAttribute("autocomplete", "off");
  expect(secretField()).toHaveAttribute("spellcheck", "false");
  // Whitespace a selection copy adds is dropped as it is pasted.
  await fill(user, ` ${KEY}\n`);
  const connect = screen.getByRole("button", { name: "Connect" });
  await user.click(connect);

  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(sent).toEqual({
    display_name: "Kraken",
    key: KEY,
    secret: SECRET,
    another: false,
  });
  expect(await screen.findByText("Kraken connected")).toBeInTheDocument();
  // The new card, its first sync followed, and a role offered at once.
  expect(
    await screen.findByRole("heading", { name: "Kraken", level: 3 }),
  ).toBeInTheDocument();
  expect(await screen.findByText("Syncing")).toBeInTheDocument();

  // Opened again, it holds nothing of the key just sent.
  await user.click(screen.getByRole("button", { name: "Connect Kraken" }));
  await dialog();
  expect(keyField()).toHaveValue("");
  expect(secretField()).toHaveValue("");
});

test("a second Kraken account is named Kraken 2", async () => {
  let sent: { display_name?: string } = {};
  const { user } = show([kraken]);
  server.use(
    http.post("/api/v1/investments/kraken", async ({ request }) => {
      sent = (await request.json()) as typeof sent;
      return HttpResponse.json(
        {
          account: { ...kraken, id: "k2", display_name: "Kraken 2" },
          sync_run: queuedRun("k2"),
        },
        { status: 201 },
      );
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  await dialog();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(sent.display_name).toBe("Kraken 2"));
});

test("a refused key shows the next step and keeps the dialog open", async () => {
  const { user } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", () =>
      conflict(AUTH, { reason: "key_refused" }),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));

  expect(await within(d).findByRole("alert")).toHaveTextContent(AUTH);
  expect(screen.getByRole("dialog", { name: "Connect Kraken" })).toBe(d);
  // That key is of no use: both parts are dropped, and focus is back on the first field,
  // with no "Paste the API key" yet.
  expect(keyField()).toHaveValue("");
  expect(secretField()).toHaveValue("");
  await waitFor(() => expect(keyField()).toHaveFocus());
  expect(keyField()).not.toHaveAttribute("aria-invalid", "true");
});

test("a missing permission or Kraken not answering keeps the key: it can't be fetched again", async () => {
  const answers = [
    conflict(NO_QUERY_FUNDS, { reason: "no_query_funds" }),
    conflict("Kraken isn't answering: try again in a few minutes.", {
      reason: "unavailable",
    }),
  ];
  const { user } = show([]);
  server.use(http.post("/api/v1/investments/kraken", () => answers.shift()!));
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  await fill(user);
  const connect = screen.getByRole("button", { name: "Connect" });

  await user.click(connect);
  expect(await within(d).findByRole("alert")).toHaveTextContent(NO_QUERY_FUNDS);
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  await waitFor(() => expect(connect).toHaveFocus());

  await user.click(connect);
  expect(await within(d).findByRole("alert")).toHaveTextContent(
    "Kraken isn't answering",
  );
  expect(secretField()).toHaveValue(SECRET);
});

test("Kraken's and finpanel's rate limits say until when, in local time", async () => {
  const until = new Date(2026, 9, 30, 14, 5);
  const answers = [
    conflict("Kraken is limiting requests: try again after 13:05 UTC.", {
      reason: "rate_limited",
      retry_at: until.toISOString(),
    }),
    HttpResponse.json(
      {
        type: "https://finpanel.dev/problems/rate-limited",
        title: "Too many requests",
        status: 429,
        detail: "Slow down",
      },
      { status: 429 },
    ),
  ];
  const { user } = show([]);
  server.use(http.post("/api/v1/investments/kraken", () => answers.shift()!));
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  expect(await within(d).findByRole("alert")).toHaveTextContent(
    /^Kraken is limiting requests\. Try again at (14:05|2:05 PM)\.$/,
  );
  await user.click(screen.getByRole("button", { name: "Connect" }));
  expect(await within(d).findByRole("alert")).toHaveTextContent(
    "Too many tries: try again in an hour.",
  );
  expect(secretField()).toHaveValue(SECRET);
});

test("errors wait for the field to be left, and a private key that isn't one says so", async () => {
  const { user } = show([]);
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  await dialog();
  // Passing through the first field says nothing.
  await user.tab();
  expect(screen.queryByText("Paste the API key from Kraken.")).toBeNull();

  await user.type(secretField(), KEY.slice(0, 10) + "!");
  expect(screen.queryByText(/Not a private key/)).not.toBeInTheDocument();
  await user.tab();
  expect(
    screen.getByText(
      "Not a private key: copy Kraken's Private Key, not the API key.",
    ),
  ).toBeInTheDocument();
  expect(secretField()).toHaveAttribute("aria-invalid", "true");
  await user.clear(secretField());
  await user.tab();
  expect(
    screen.getByText("Paste the private key from Kraken."),
  ).toBeInTheDocument();
});

test("while connecting, the fields and Cancel wait and the button says so", async () => {
  const { user } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", async () => {
      await delay("infinite");
      return HttpResponse.json({});
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  const busy = await within(d).findByRole("button", { name: "Connecting" });
  expect(busy).toHaveAttribute("aria-busy", "true");
  expect(keyField()).toBeDisabled();
  expect(secretField()).toBeDisabled();
  expect(within(d).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(d.querySelector("form")).toHaveAttribute("aria-busy", "true");
});

test("a refused key's card offers Replace key in its alert, and Replace mode PUTs to the same account", async () => {
  let put: { path?: string; body?: unknown } = {};
  const refused = {
    ...kraken,
    connection_status: "failed",
    last_sync_status: "credentials",
    last_sync_error: AUTH,
  };
  const { user, list } = show([refused]);
  server.use(
    http.put("/api/v1/investments/kraken/:id", async ({ request, params }) => {
      put = { path: params.id as string, body: await request.json() };
      list.current = [kraken];
      return HttpResponse.json(queuedRun("k1"), { status: 202 });
    }),
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(AUTH);
  // The header doesn't repeat the fix the alert holds.
  expect(
    screen.getAllByRole("button", { name: "Replace key for Kraken" }),
  ).toHaveLength(1);
  await user.click(
    within(alert).getByRole("button", { name: "Replace key for Kraken" }),
  );
  const d = await screen.findByRole("dialog", {
    name: "Replace key for Kraken",
  });
  // Done before: the guide starts closed.
  expect(
    within(d).getByRole("button", { name: "How to create a key" }),
  ).toHaveAttribute("aria-expanded", "false");
  await fill(user);
  await user.click(within(d).getByRole("button", { name: "Replace key" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(put).toEqual({ path: "k1", body: { key: KEY, secret: SECRET } });
  expect(await screen.findByText("Key replaced")).toBeInTheDocument();
  expect(await screen.findByText("Active")).toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Kraken", level: 3 }),
    ).toHaveFocus(),
  );
});

test("?replaceKey= opens the key dialog for that account, then leaves the URL", async () => {
  const refused = { ...kraken, connection_status: "failed" };
  const { router } = show([refused], "/?replaceKey=k1");
  expect(
    await screen.findByRole("dialog", { name: "Replace key for Kraken" }),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("replaceKey"),
  );
});

/** Everything the app's caches hold, as text: the key must be nowhere in it. */
const cached = (qc: QueryClient) =>
  JSON.stringify([
    qc
      .getMutationCache()
      .getAll()
      .map((m) => m.state.variables),
    qc
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
  ]);

test("once the dialog has closed, the app keeps neither part of the key anywhere", async () => {
  const { user, list, queryClient } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", () => {
      list.current = [kraken];
      return HttpResponse.json(
        { account: kraken, sync_run: queuedRun("k1") },
        { status: 201 },
      );
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  await dialog();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await waitFor(() => {
    expect(cached(queryClient)).not.toContain(SECRET);
    expect(cached(queryClient)).not.toContain(KEY);
  });
});

test("a key another connected account holds is of no use here: both parts are dropped", async () => {
  const { user, queryClient } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", () =>
      conflict(
        "This Kraken key is connected already, to Kraken: its coins would count twice.",
        { reason: "taken" },
      ),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  expect(await within(d).findByRole("alert")).toHaveTextContent(
    "connected already, to Kraken",
  );
  expect(keyField()).toHaveValue("");
  expect(secretField()).toHaveValue("");
  // The request that sent it is dropped with it.
  await waitFor(() => expect(cached(queryClient)).not.toContain(SECRET));
});

test("a key that is a disconnected account's own is kept, and connects that account again", async () => {
  let put: { path?: string; body?: unknown } = {};
  const old = {
    ...kraken,
    id: "k-old",
    display_name: "Old Kraken",
    connection_status: "revoked",
  };
  const { user } = show([old]);
  server.use(
    http.post("/api/v1/investments/kraken", () =>
      conflict(
        "This key belongs to Old Kraken. Use Replace key on it to connect it again.",
        {
          reason: "disconnected_twin",
          account_id: "k-old",
          account_name: "Old Kraken",
        },
      ),
    ),
    http.put("/api/v1/investments/kraken/:id", async ({ request, params }) => {
      put = { path: params.id as string, body: await request.json() };
      return HttpResponse.json(queuedRun("k-old"), { status: 202 });
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  const alert = await within(d).findByRole("alert");
  expect(alert).toHaveTextContent("This key belongs to Old Kraken.");
  // Kraken shows the private key once: nothing to paste again.
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  await user.click(
    within(alert).getByRole("button", { name: "Connect Old Kraken again" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(put).toEqual({ path: "k-old", body: { key: KEY, secret: SECRET } });
  expect(await screen.findByText("Key replaced")).toBeInTheDocument();
});

const MAYBE =
  "Is this key for Kraken or Old Kraken? If so, connect it there: a second account would count its coins twice.";

/** Ruling 114: a key that may be one of the household's Kraken accounts'. */
function maybeSame() {
  const old = {
    ...kraken,
    id: "k-old",
    display_name: "Old Kraken",
    connection_status: "revoked",
  };
  const posts: unknown[] = [];
  let put: { path?: string; body?: unknown } = {};
  const shown = show([kraken, old]);
  server.use(
    http.post("/api/v1/investments/kraken", async ({ request }) => {
      const body = (await request.json()) as { another?: boolean };
      posts.push(body);
      if (!body.another)
        return conflict(MAYBE, {
          reason: "maybe_same",
          accounts: [
            { account_id: "k1", account_name: "Kraken", connected: true },
            {
              account_id: "k-old",
              account_name: "Old Kraken",
              connected: false,
            },
          ],
        });
      return HttpResponse.json(
        {
          account: { ...kraken, id: "k2", display_name: "Kraken 2" },
          sync_run: queuedRun("k2"),
        },
        { status: 201 },
      );
    }),
    http.put("/api/v1/investments/kraken/:id", async ({ request, params }) => {
      put = { path: params.id as string, body: await request.json() };
      return HttpResponse.json(queuedRun(params.id as string), {
        status: 202,
      });
    }),
  );
  return { ...shown, posts, put: () => put };
}

async function askedMaybeSame(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  await fill(user);
  await user.click(within(d).getByRole("button", { name: "Connect" }));
  const alert = await within(d).findByRole("alert");
  return { d, alert };
}

test("a key that may be an account already there asks, keeps the key, and offers each answer", async () => {
  const { user, posts } = maybeSame();
  const { alert } = await askedMaybeSame(user);
  expect(alert).toHaveTextContent(MAYBE);
  // Kraken shows the private key once: nothing to paste again, whatever the answer.
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  const answers = within(alert)
    .getAllByRole("button")
    .map((b) => b.textContent);
  expect(answers).toEqual([
    "Replace key on Kraken",
    "Connect Old Kraken again",
    "It's another Kraken account",
  ]);
  // The first answer takes focus: Connect would only ask again.
  await waitFor(() =>
    expect(
      within(alert).getByRole("button", { name: "Replace key on Kraken" }),
    ).toHaveFocus(),
  );
  // Nothing was created by asking.
  expect(posts).toEqual([
    { display_name: "Kraken 2", key: KEY, secret: SECRET, another: false },
  ]);
});

test("It's another Kraken account connects it as a new account", async () => {
  const { user, posts } = maybeSame();
  const { alert } = await askedMaybeSame(user);
  await user.click(
    within(alert).getByRole("button", { name: "It's another Kraken account" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(posts[1]).toEqual({
    display_name: "Kraken 2",
    key: KEY,
    secret: SECRET,
    another: true,
  });
  expect(await screen.findByText("Kraken connected")).toBeInTheDocument();
});

test("Replace key on a connected account puts the pasted key on it", async () => {
  const { user, put } = maybeSame();
  const { alert } = await askedMaybeSame(user);
  await user.click(
    within(alert).getByRole("button", { name: "Replace key on Kraken" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(put()).toEqual({ path: "k1", body: { key: KEY, secret: SECRET } });
  expect(await screen.findByText("Key replaced")).toBeInTheDocument();
});

test("Connect again on a disconnected account named by the question puts the key back on it", async () => {
  const { user, put } = maybeSame();
  const { alert } = await askedMaybeSame(user);
  await user.click(
    within(alert).getByRole("button", { name: "Connect Old Kraken again" }),
  );
  await waitFor(() =>
    expect(put()).toEqual({
      path: "k-old",
      body: { key: KEY, secret: SECRET },
    }),
  );
});

test("Connect again on a disconnected card puts the new key on that same account", async () => {
  let put: { path?: string; body?: unknown } = {};
  const { user } = show([{ ...kraken, connection_status: "revoked" }]);
  server.use(
    http.put("/api/v1/investments/kraken/:id", async ({ request, params }) => {
      put = { path: params.id as string, body: await request.json() };
      return HttpResponse.json(queuedRun("k1"), { status: 202 });
    }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Connect Kraken to Kraken again",
    }),
  );
  const d = await screen.findByRole("dialog", {
    name: "Replace key for Kraken",
  });
  await fill(user);
  await user.click(within(d).getByRole("button", { name: "Replace key" }));
  await waitFor(() =>
    expect(put).toEqual({ path: "k1", body: { key: KEY, secret: SECRET } }),
  );
});

test("the new account's name waits for the accounts list: Connect stays off until it has loaded", async () => {
  let release = () => {};
  const loaded = new Promise<void>((r) => (release = r));
  let sent: { display_name?: string } = {};
  server.use(
    http.get("/api/v1/accounts", async () => {
      await loaded;
      return HttpResponse.json([kraken]);
    }),
    http.post("/api/v1/investments/kraken", async ({ request }) => {
      sent = (await request.json()) as typeof sent;
      return HttpResponse.json(
        {
          account: { ...kraken, id: "k2", display_name: "Kraken 2" },
          sync_run: queuedRun("k2"),
        },
        { status: 201 },
      );
    }),
  );
  // As from the empty Investments page, where the accounts may not be read yet.
  render(
    <ConnectKrakenDialog
      mode="connect"
      onClose={() => {}}
      onConnected={() => {}}
      onReplaced={() => {}}
    />,
    { wrapper: TestProviders },
  );
  const user = userEvent.setup();
  await dialog();
  await fill(user);
  const connect = screen.getByRole("button", { name: "Connect" });
  expect(connect).toBeDisabled();
  release();
  await waitFor(() => expect(connect).toBeEnabled());
  await user.click(connect);
  await waitFor(() => expect(sent.display_name).toBe("Kraken 2"));
});

test("Cancel sits before Connect: on the left, the primary on the right", async () => {
  const { user } = show([]);
  await user.click(
    await screen.findByRole("button", { name: "Connect Kraken" }),
  );
  const d = await dialog();
  const cancel = within(d).getByRole("button", { name: "Cancel" });
  const connect = within(d).getByRole("button", { name: "Connect" });
  expect(cancel.compareDocumentPosition(connect)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(cancel).toHaveClass("mr-auto");
});
