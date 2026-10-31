import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { delay } from "msw";
import { QueryClient } from "@tanstack/react-query";
import { GuidePanelHost } from "@/app/guide";
import type { NavigateFn } from "@/app/navigate";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { KrakenCard } from "./KrakenCard";
import { KrakenKeyForm } from "./KrakenKeyForm";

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
  in_expenses: false,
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

/** The Kraken card (Admin → Integrations) over `accounts`, at `path`. */
function show(accounts: unknown[], path = "/") {
  const list = { current: accounts };
  const navigate = vi.fn<NavigateFn>();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  server.use(
    // Archived accounts only with `include_archived`, which lists every account, as the
    // server does.
    http.get("/api/v1/accounts", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("include_archived") === "true"
          ? list.current
          : list.current.filter(
              (a) => (a as { archived_at: string | null }).archived_at === null,
            ),
      ),
    ),
    // A first sync stays queued: the line says Syncing meanwhile.
    http.get("/api/v1/jobs/runs/:id", async () => {
      await delay("infinite");
      return HttpResponse.json({});
    }),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders queryClient={queryClient} navigate={navigate}>
        <KrakenCard />
        <GuidePanelHost />
      </TestProviders>
    ),
  });
  window.history.replaceState(null, "", path);
  const router = createRouter({ routeTree: rootRoute });
  render(<RouterProvider router={router} />);
  return { user: userEvent.setup(), list, router, queryClient, navigate };
}

const form = (name = "Connect Kraken") => screen.findByRole("form", { name });
const keyField = () => screen.getByLabelText("API key");
const secretField = () => screen.getByLabelText("Private key");
const lines = () => screen.findByRole("list", { name: "Kraken keys" });
/** A line's ⋯ button. */
const more = (name: string) =>
  screen.findByRole("button", { name: `More actions for ${name}` });

/** Opens a line's ⋯ menu and chooses `item`. */
async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  item: string,
) {
  await user.click(await more(name));
  await user.click(screen.getByRole("menuitem", { name: item }));
}

/** What a line's ⋯ menu offers, read and closed again. */
async function menuOf(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await more(name));
  const items = within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
  await user.keyboard("{Escape}");
  return items;
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  key = KEY,
  secret = SECRET,
) {
  await user.type(keyField(), key);
  await user.type(secretField(), secret);
}

test("with no key, the card shows the form on its own and the guide's button, without opening the guide or taking focus", async () => {
  show([], "/admin/integrations");
  const card = await screen.findByRole("region", { name: "Kraken" });
  expect(
    within(card).getByRole("heading", { name: "Kraken", level: 2 }),
  ).toHaveAttribute("id", "kraken");
  expect(
    within(card).getByText("Your Kraken coins and cash, synced every 6 hours."),
  ).toBeInTheDocument();
  const readOnly = within(card).getByText("Read-only: can't trade or withdraw");
  const f = await form();
  expect(f).toHaveAttribute("aria-describedby", readOnly.id);
  // The guide opens beside the page, only when asked for: a panel opening by itself would
  // take a third of the page and the focus.
  expect(
    within(card).getByRole("button", { name: "Set up Kraken: step by step" }),
  ).toHaveAttribute("data-guide-entry", "kraken");
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(within(card).queryByRole("list")).toBeNull();
  // Nothing to go back to: no Cancel, and no list of keys.
  expect(
    within(f).queryByRole("button", { name: "Cancel" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Kraken keys" })).toBeNull();
  // Shown on load, it never steals focus.
  expect(keyField()).not.toHaveFocus();
});

test("the guide opens beside the card, links to Kraken and the full guide, and Go to the key field lands on the API key", async () => {
  const { user } = show([], "/admin/integrations");
  await form();
  await user.click(
    screen.getByRole("button", { name: "Set up Kraken: step by step" }),
  );
  const panel = screen.getByRole("complementary", { name: "Set up Kraken" });
  expect(
    within(panel).getByRole("button", { name: "Close the guide" }),
  ).toHaveFocus();
  expect(within(panel).getAllByRole("listitem")).toHaveLength(4);
  expect(
    within(panel).getByRole("link", { name: "pro.kraken.com" }),
  ).toHaveAttribute("href", "https://pro.kraken.com");
  expect(
    within(panel).getByRole("link", { name: "Full guide" }),
  ).toHaveAttribute(
    "href",
    expect.stringMatching(/docs\/guides\/kraken\.md#create-a-read-only-key$/),
  );
  // Docked beside the card, the card's button now hides the guide.
  expect(screen.getByRole("button", { name: "Hide guide" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );

  await user.click(
    within(panel).getByRole("button", { name: "Go to the key field" }),
  );
  expect(screen.queryByRole("complementary")).toBeNull();
  await waitFor(() => expect(keyField()).toHaveFocus());
});

test("with keys, Go to the key field lands on Add another key", async () => {
  const { user } = show([kraken], "/admin/integrations");
  await lines();
  await user.click(
    screen.getByRole("button", { name: "Set up Kraken: step by step" }),
  );
  await user.click(screen.getByRole("button", { name: "Go to the key field" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Add another key" }),
    ).toHaveFocus(),
  );
});

test("the private key field is masked, and Connect adds the line, syncing, with focus on it", async () => {
  let sent: unknown = null;
  const { user, list, navigate } = show([]);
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
  await form();
  expect(secretField()).toHaveAttribute("type", "password");
  expect(keyField()).toHaveAttribute("autocomplete", "off");
  expect(secretField()).toHaveAttribute("spellcheck", "false");
  // Whitespace a selection copy adds is dropped as it is pasted.
  await fill(user, ` ${KEY}\n`);
  await user.click(screen.getByRole("button", { name: "Connect" }));

  expect(await screen.findByText("Kraken connected")).toBeInTheDocument();
  expect(sent).toEqual({
    display_name: "Kraken",
    key: KEY,
    secret: SECRET,
    another: false,
  });
  // The new line, its first sync followed, and focus on its name.
  const ul = await lines();
  expect(await within(ul).findByText("Syncing")).toBeInTheDocument();
  await waitFor(() => expect(within(ul).getByText("Kraken")).toHaveFocus());

  // The toast leads to the new account's settings on Accounts (its name, its role).
  await user.click(screen.getByRole("button", { name: "Open in Accounts" }));
  expect(navigate).toHaveBeenCalledWith({
    to: "/admin/accounts",
    search: { account: "k1" },
  });

  // Opened again, the form holds nothing of the key just sent.
  await user.click(screen.getByRole("button", { name: "Add another key" }));
  await form();
  expect(keyField()).toHaveValue("");
  expect(secretField()).toHaveValue("");
});

test("Add another key opens the form in its place, focused, and names the account Kraken 2", async () => {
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
    await screen.findByRole("button", { name: "Add another key" }),
  );
  const f = await form();
  // Below the list: never above what was clicked.
  expect(
    (await lines()).compareDocumentPosition(f) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Add another key" }),
  ).not.toBeInTheDocument();
  expect(keyField()).toHaveFocus();
  await fill(user);
  await user.click(within(f).getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(sent.display_name).toBe("Kraken 2"));
});

test("a refused key shows the next step, keeps the form, and drops both parts", async () => {
  const { user } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", () =>
      conflict(AUTH, { reason: "key_refused" }),
    ),
  );
  const f = await form();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));

  expect(await within(f).findByRole("alert")).toHaveTextContent(AUTH);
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
  const f = await form();
  await fill(user);
  const connect = screen.getByRole("button", { name: "Connect" });

  await user.click(connect);
  expect(await within(f).findByRole("alert")).toHaveTextContent(NO_QUERY_FUNDS);
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  await waitFor(() => expect(connect).toHaveFocus());

  await user.click(connect);
  expect(await within(f).findByRole("alert")).toHaveTextContent(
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
  const f = await form();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  expect(await within(f).findByRole("alert")).toHaveTextContent(
    /^Kraken is limiting requests\. Try again at (14:05|2:05 PM)\.$/,
  );
  await user.click(screen.getByRole("button", { name: "Connect" }));
  expect(await within(f).findByRole("alert")).toHaveTextContent(
    "Too many tries: try again in an hour.",
  );
  expect(secretField()).toHaveValue(SECRET);
});

test("errors wait for the field to be left, and a private key that isn't one says so", async () => {
  const { user } = show([]);
  await form();
  // Passing through the first field says nothing.
  await user.click(keyField());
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
  const { user } = show([kraken]);
  server.use(
    http.post("/api/v1/investments/kraken", async () => {
      await delay("infinite");
      return HttpResponse.json({});
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Add another key" }),
  );
  const f = await form();
  await fill(user);
  await user.click(within(f).getByRole("button", { name: "Connect" }));
  const busy = await within(f).findByRole("button", { name: "Connecting" });
  expect(busy).toHaveAttribute("aria-busy", "true");
  expect(keyField()).toBeDisabled();
  expect(secretField()).toBeDisabled();
  expect(within(f).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(f).toHaveAttribute("aria-busy", "true");
});

test("Cancel sits before the primary, on the left; it and Escape go back to the button that opened the form", async () => {
  const { user } = show([kraken]);
  const add = await screen.findByRole("button", { name: "Add another key" });
  await user.click(add);
  let f = await form();
  const cancel = within(f).getByRole("button", { name: "Cancel" });
  const connect = within(f).getByRole("button", { name: "Connect" });
  expect(cancel.compareDocumentPosition(connect)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(cancel).toHaveClass("mr-auto");
  await user.type(keyField(), KEY);
  await user.click(cancel);
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Add another key" }),
    ).toHaveFocus(),
  );

  await user.click(
    screen.getByRole("button", { name: "Replace key for Kraken" }),
  );
  f = await form("Replace key for Kraken");
  expect(keyField()).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Replace key for Kraken" }),
    ).toHaveFocus(),
  );
});

test("a line says the key's state, with the key's button and then ⋯ outermost", async () => {
  const second = {
    ...kraken,
    id: "k2",
    display_name: "Kraken 2",
    last_synced_at: null,
    last_sync_status: null,
  };
  const limited = {
    ...kraken,
    id: "k3",
    display_name: "Kraken 3",
    last_sync_status: "rate_limited",
  };
  const gone = {
    ...kraken,
    id: "k4",
    display_name: "Kraken 4",
    connection_status: "revoked",
  };
  const { user } = show([kraken, second, limited, gone]);
  const items = within(await lines()).getAllByRole("listitem");
  expect(items).toHaveLength(4);

  const [active, never, rateLimited, disconnected] = items as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  expect(within(active).getByText("Active")).toBeInTheDocument();
  expect(within(active).getByText(/^Synced/)).toBeInTheDocument();
  const buttons = within(active).getAllByRole("button");
  expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
    "Replace key for Kraken",
    "More actions for Kraken",
  ]);
  expect(buttons[1]).toHaveAttribute("aria-haspopup", "menu");
  expect(await menuOf(user, "Kraken")).toEqual([
    "Disconnect",
    "Archive",
    "Delete",
  ]);

  expect(within(never).getByText("No sync yet")).toBeInTheDocument();
  expect(
    within(rateLimited).getByRole("button", { name: "Kraken sync" }),
  ).toBeInTheDocument();

  expect(within(disconnected).getByText("Disconnected")).toBeInTheDocument();
  expect(
    within(disconnected).getByText("Coins kept at last units"),
  ).toBeInTheDocument();
  // No key left to disconnect: Connect again shown, and the menu archives or deletes.
  const revokedButtons = within(disconnected).getAllByRole("button");
  expect(revokedButtons.map((b) => b.getAttribute("aria-label"))).toEqual([
    "Connect again: Kraken 4",
    "More actions for Kraken 4",
  ]);
  expect(await menuOf(user, "Kraken 4")).toEqual(["Archive", "Delete"]);
});

test("a refused key's line names the fix, opens its form under it, and PUTs to the same account", async () => {
  let put: { path?: string; body?: unknown } = {};
  const refused = {
    ...kraken,
    connection_status: "failed",
    last_sync_status: "credentials",
    last_sync_error: AUTH,
  };
  const other = { ...kraken, id: "k2", display_name: "Kraken 2" };
  const { user, list } = show([refused, other]);
  server.use(
    http.put("/api/v1/investments/kraken/:id", async ({ request, params }) => {
      put = { path: params.id as string, body: await request.json() };
      list.current = [kraken, other];
      return HttpResponse.json(queuedRun("k1"), { status: 202 });
    }),
  );
  const [line] = within(await lines()).getAllByRole("listitem") as [
    HTMLElement,
  ];
  expect(within(line).getByText("Key refused")).toBeInTheDocument();
  expect(within(line).getByText(/^Last synced/)).toBeInTheDocument();
  expect(within(line).getByText(AUTH)).toBeInTheDocument();
  // A refused key can still be forgotten.
  expect(await menuOf(user, "Kraken")).toEqual([
    "Disconnect",
    "Archive",
    "Delete",
  ]);
  await user.click(
    within(line).getByRole("button", { name: "Replace key for Kraken" }),
  );
  const f = await within(line).findByRole("form", {
    name: "Replace key for Kraken",
  });
  // Its own buttons go while the form is open; the others' wait.
  expect(
    within(line).queryByRole("button", { name: "Replace key for Kraken" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Replace key for Kraken 2" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "More actions for Kraken 2" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Add another key" }),
  ).toBeDisabled();

  await fill(user);
  await user.click(within(f).getByRole("button", { name: "Replace key" }));
  expect(await screen.findByText("Key replaced")).toBeInTheDocument();
  expect(put).toEqual({ path: "k1", body: { key: KEY, secret: SECRET } });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Replace key for Kraken" }),
    ).toHaveFocus(),
  );
  expect(await within(line).findByText("Syncing")).toBeInTheDocument();
});

test("?replaceKey= opens that line's form, focused, then leaves the URL", async () => {
  const refused = { ...kraken, connection_status: "failed" };
  const { router } = show([refused], "/?replaceKey=k1");
  await form("Replace key for Kraken");
  await waitFor(() => expect(keyField()).toHaveFocus());
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("replaceKey"),
  );
});

test("?replaceKey= on a disconnected line opens its Connect again form", async () => {
  show([{ ...kraken, connection_status: "revoked" }], "/?replaceKey=k1");
  const f = await form("Connect Kraken again");
  expect(
    within(f).getByRole("button", { name: "Connect again" }),
  ).toBeInTheDocument();
});

test("?replaceKey= for an account that isn't there opens nothing and says so", async () => {
  show([kraken], "/?replaceKey=gone");
  expect(
    await screen.findByText(
      "That Kraken key is no longer here: its account may be archived or deleted.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
});

test("?kraken=connect focuses the form for a first key, then leaves the URL", async () => {
  const { router } = show([], "/?kraken=connect");
  await form();
  await waitFor(() => expect(keyField()).toHaveFocus());
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("kraken"),
  );
});

test("?kraken=connect with a key already there opens Add another key's form", async () => {
  show([kraken], "/?kraken=connect");
  await form();
  await waitFor(() => expect(keyField()).toHaveFocus());
  expect(
    screen.queryByRole("button", { name: "Add another key" }),
  ).not.toBeInTheDocument();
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

test("once the form has closed, the app keeps neither part of the key anywhere", async () => {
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
  await form();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  await lines();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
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
  const f = await form();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  expect(await within(f).findByRole("alert")).toHaveTextContent(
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
    await screen.findByRole("button", { name: "Add another key" }),
  );
  const f = await form();
  await fill(user);
  await user.click(within(f).getByRole("button", { name: "Connect" }));
  const alert = await within(f).findByRole("alert");
  expect(alert).toHaveTextContent("This key belongs to Old Kraken.");
  // Kraken shows the private key once: nothing to paste again.
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  await user.click(
    within(alert).getByRole("button", { name: "Connect Old Kraken again" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("form")).not.toBeInTheDocument(),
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
    await screen.findByRole("button", { name: "Add another key" }),
  );
  const f = await form();
  await fill(user);
  await user.click(within(f).getByRole("button", { name: "Connect" }));
  const alert = await within(f).findByRole("alert");
  return { f, alert };
}

test("a key that may be an account already there asks, keeps the key, and offers each answer", async () => {
  const { user, posts } = maybeSame();
  const { f, alert } = await askedMaybeSame(user);
  expect(alert).toHaveTextContent(MAYBE);
  // Kraken shows the private key once: nothing to paste again, whatever the answer.
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  const answers = within(alert).getAllByRole("button");
  expect(answers.map((b) => b.textContent)).toEqual([
    "Replace key on Kraken",
    "Connect Old Kraken again",
    "It's another Kraken account",
  ]);
  // Secondary, all of them: the form's Connect stays its only primary.
  for (const b of answers) expect(b).not.toHaveClass("bg-primary");
  expect(within(f).getByRole("button", { name: "Connect" })).toHaveClass(
    "bg-primary",
  );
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
    expect(screen.queryByRole("form")).not.toBeInTheDocument(),
  );
  expect(posts[1]).toEqual({
    display_name: "Kraken 2",
    key: KEY,
    secret: SECRET,
    another: true,
  });
  expect(await screen.findByText("Kraken connected")).toBeInTheDocument();
});

test("Replace key on a connected account puts the pasted key on it, and that line syncs", async () => {
  const { user, put } = maybeSame();
  const { alert } = await askedMaybeSame(user);
  await user.click(
    within(alert).getByRole("button", { name: "Replace key on Kraken" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("form")).not.toBeInTheDocument(),
  );
  expect(put()).toEqual({ path: "k1", body: { key: KEY, secret: SECRET } });
  expect(await screen.findByText("Key replaced")).toBeInTheDocument();
  const [line] = within(await lines()).getAllByRole("listitem") as [
    HTMLElement,
  ];
  expect(await within(line).findByText("Syncing")).toBeInTheDocument();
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

test("Connect again on a disconnected line puts the new key on that same account", async () => {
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
      name: "Connect again: Kraken",
    }),
  );
  const f = await form("Connect Kraken again");
  expect(keyField()).toHaveFocus();
  await fill(user);
  await user.click(within(f).getByRole("button", { name: "Connect again" }));
  await waitFor(() =>
    expect(put).toEqual({ path: "k1", body: { key: KEY, secret: SECRET } }),
  );
});

test("Disconnect asks what happens to the account; Keep, the default, forgets only the key, and focus lands on Connect again", async () => {
  let removed: string | null = null;
  const { user, list } = show([kraken]);
  server.use(
    http.delete("/api/v1/investments/kraken/:id", ({ params }) => {
      removed = params.id as string;
      list.current = [{ ...kraken, connection_status: "revoked" }];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await choose(user, "Kraken", "Disconnect");
  const dialog = await screen.findByRole("dialog", {
    name: "Disconnect Kraken from Kraken?",
  });
  expect(dialog).toHaveTextContent(
    "finpanel forgets the key. Delete it on Kraken too: profile icon › Settings › Connections & API.",
  );
  const group = within(dialog).getByRole("radiogroup", {
    name: "What happens to the account?",
  });
  const keep = within(group).getByRole("radio", {
    name: /^Keep the account and its coins/,
  });
  expect(keep).toBeChecked();
  await waitFor(() => expect(keep).toHaveFocus());
  expect(group).toHaveTextContent(
    "Stops updating. Coins stay counted at their last units.",
  );
  expect(group).toHaveTextContent(
    "Its coins, their history and its cash go too.",
  );
  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  const confirm = within(dialog).getByRole("button", { name: "Disconnect" });
  expect(cancel.compareDocumentPosition(confirm)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(confirm).toHaveClass("bg-danger");
  await user.click(confirm);
  expect(
    await screen.findByText(
      "Disconnected from Kraken. Kraken keeps its coins.",
    ),
  ).toBeInTheDocument();
  expect(removed).toBe("k1");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Connect again: Kraken" }),
    ).toHaveFocus(),
  );
});

test("cancelling Disconnect or Delete puts focus back on the line's ⋯", async () => {
  const gone = {
    ...kraken,
    id: "k2",
    display_name: "Old Kraken",
    connection_status: "revoked",
  };
  const { user } = show([kraken, gone]);
  server.use(deletionImpact());

  const disconnect = await more("Kraken");
  await choose(user, "Kraken", "Disconnect");
  const dialog = await screen.findByRole("dialog", {
    name: "Disconnect Kraken from Kraken?",
  });
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(disconnect).toHaveFocus());

  const del = await more("Old Kraken");
  await choose(user, "Old Kraken", "Delete");
  const second = await screen.findByRole("dialog", {
    name: "Delete Old Kraken?",
  });
  await user.click(within(second).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(del).toHaveFocus());
});

test("a failed Disconnect says why inside the dialog", async () => {
  const { user } = show([kraken]);
  server.use(
    http.delete("/api/v1/investments/kraken/:id", () =>
      conflict("Something went wrong."),
    ),
  );
  await choose(user, "Kraken", "Disconnect");
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Something went wrong.",
  );
});

test("a list that can't load says so, never an empty form", async () => {
  show([]);
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json(
        { title: "Boom", status: 500, detail: "Boom" },
        { status: 500 },
      ),
    ),
  );
  const text = await screen.findByText(
    "Couldn't load the Kraken keys. Reload the page to try again.",
  );
  expect(text.closest('[role="status"]')).not.toBeNull();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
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
  render(
    <KrakenKeyForm
      mode="connect"
      onConnected={() => {}}
      onReplaced={() => {}}
    />,
    { wrapper: TestProviders },
  );
  const user = userEvent.setup();
  await form();
  await fill(user);
  const connect = screen.getByRole("button", { name: "Connect" });
  expect(connect).toBeDisabled();
  release();
  await waitFor(() => expect(connect).toBeEnabled());
  await user.click(connect);
  await waitFor(() => expect(sent.display_name).toBe("Kraken 2"));
});

test("a refetch that fails keeps the lines and an open form with what was pasted, and says so", async () => {
  const other = { ...kraken, id: "k2", display_name: "Kraken 2" };
  const { user, queryClient } = show([kraken, other]);
  await user.click(
    await screen.findByRole("button", { name: "Replace key for Kraken 2" }),
  );
  await form("Replace key for Kraken 2");
  await fill(user);
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json(
        { title: "Boom", status: 500, detail: "Boom" },
        { status: 500 },
      ),
    ),
  );
  await queryClient.refetchQueries({ queryKey: ["accounts"] });
  const text = await screen.findByText(
    "Couldn't refresh the Kraken keys: showing them as last loaded.",
  );
  expect(text.closest('[role="status"]')).not.toBeNull();
  // Nothing torn down: Kraken shows the private key once.
  const ul = screen.getByRole("list", { name: "Kraken keys" });
  // Below the lines and the open form, never above what is being typed in.
  expect(
    ul.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  expect(
    screen.queryByText(
      "Couldn't load the Kraken keys. Reload the page to try again.",
    ),
  ).not.toBeInTheDocument();
});

test("a first connect empties the form at once, before the new line has loaded", async () => {
  const { user } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", () => {
      // The list's refetch hangs: the form is still the one shown.
      server.use(
        http.get("/api/v1/accounts", async () => {
          await delay("infinite");
          return HttpResponse.json([]);
        }),
      );
      return HttpResponse.json(
        { account: kraken, sync_run: queuedRun("k1") },
        { status: 201 },
      );
    }),
  );
  await form();
  await fill(user);
  await user.click(screen.getByRole("button", { name: "Connect" }));
  expect(await screen.findByText("Kraken connected")).toBeInTheDocument();
  await waitFor(() => expect(keyField()).toHaveValue(""));
  expect(secretField()).toHaveValue("");
  expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
});

test("a key put on an archived account from the first form empties it, and focus goes to the card", async () => {
  let put: string | null = null;
  const { user } = show([]);
  server.use(
    http.post("/api/v1/investments/kraken", () =>
      conflict(MAYBE, {
        reason: "maybe_same",
        accounts: [
          { account_id: "k-old", account_name: "Old Kraken", connected: true },
        ],
      }),
    ),
    http.put("/api/v1/investments/kraken/:id", ({ params }) => {
      put = params.id as string;
      return HttpResponse.json(queuedRun("k-old"), { status: 202 });
    }),
  );
  const f = await form();
  await fill(user);
  await user.click(within(f).getByRole("button", { name: "Connect" }));
  const alert = await within(f).findByRole("alert");
  await user.click(
    within(alert).getByRole("button", { name: "Replace key on Old Kraken" }),
  );
  expect(await screen.findByText("Key replaced")).toBeInTheDocument();
  expect(put).toBe("k-old");
  // Archived, the account has no line here: the form is fresh, and focus isn't lost.
  await waitFor(() => expect(keyField()).toHaveValue(""));
  expect(secretField()).toHaveValue("");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Kraken", level: 2 }),
    ).toHaveFocus(),
  );
});

test("a link to another line leaves an open form and its pasted key alone, and brings it back into focus", async () => {
  const other = { ...kraken, id: "k2", display_name: "Kraken 2" };
  const { user, router } = show([kraken, other]);
  await user.click(
    await screen.findByRole("button", { name: "Replace key for Kraken 2" }),
  );
  await form("Replace key for Kraken 2");
  await fill(user);
  await user.click(document.body);
  await router.navigate({ to: "/", search: { replaceKey: "k1" } as never });
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("replaceKey"),
  );
  expect(
    screen.queryByRole("form", { name: "Replace key for Kraken" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("form", { name: "Replace key for Kraken 2" }));
  expect(keyField()).toHaveValue(KEY);
  expect(secretField()).toHaveValue(SECRET);
  await waitFor(() => expect(keyField()).toHaveFocus());
});

test.each(["Cancel", "Escape"])(
  "a kept key closed with %s leaves nothing of it in the app's caches",
  async (how) => {
    const { user, queryClient } = show([kraken]);
    server.use(
      http.post("/api/v1/investments/kraken", () =>
        conflict(NO_QUERY_FUNDS, { reason: "no_query_funds" }),
      ),
    );
    await user.click(
      await screen.findByRole("button", { name: "Add another key" }),
    );
    const f = await form();
    await fill(user);
    await user.click(within(f).getByRole("button", { name: "Connect" }));
    await within(f).findByRole("alert");
    expect(secretField()).toHaveValue(SECRET);
    if (how === "Cancel")
      await user.click(within(f).getByRole("button", { name: "Cancel" }));
    else {
      await user.click(keyField());
      await user.keyboard("{Escape}");
    }
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(cached(queryClient)).not.toContain(SECRET);
      expect(cached(queryClient)).not.toContain(KEY);
    });
  },
);

describe("a link brings the form it opens into view", () => {
  const original = Element.prototype.scrollIntoView;
  const scrolled = vi.fn();
  beforeEach(() => {
    scrolled.mockClear();
    Element.prototype.scrollIntoView = scrolled;
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });
  /** Whether `el` was scrolled to the middle of the screen. */
  const centred = (el: Element) =>
    scrolled.mock.contexts.some(
      (c, i) =>
        c === el &&
        (scrolled.mock.calls[i]?.[0] as ScrollIntoViewOptions)?.block ===
          "center",
    );

  test("?replaceKey= centres that line's form", async () => {
    show(
      [kraken, { ...kraken, id: "k2", display_name: "Kraken 2" }],
      "/?replaceKey=k2",
    );
    const f = await form("Replace key for Kraken 2");
    await waitFor(() => expect(centred(f)).toBe(true));
    expect(keyField()).toHaveFocus();
  });

  test("?kraken=connect centres the form for a first key", async () => {
    show([], "/?kraken=connect");
    const f = await form();
    await waitFor(() => expect(centred(f)).toBe(true));
    expect(keyField()).toHaveFocus();
  });

  test("a click opens a form without scrolling the page", async () => {
    const { user } = show([kraken]);
    await user.click(
      await screen.findByRole("button", { name: "Replace key for Kraken" }),
    );
    const f = await form("Replace key for Kraken");
    expect(keyField()).toHaveFocus();
    expect(centred(f)).toBe(false);
  });
});

test("the lines span their column; only the form's fields are capped, like other cards' inputs", async () => {
  const { user } = show([kraken]);
  const ul = await lines();
  expect(ul.closest(".max-w-2xl")).toBeNull();
  await user.click(
    screen.getByRole("button", { name: "Replace key for Kraken" }),
  );
  await form("Replace key for Kraken");
  expect(keyField().closest(".max-w-xl")).not.toBeNull();
  expect(secretField().closest(".max-w-xl")).not.toBeNull();
  expect(
    screen.getByRole("button", { name: "Replace key" }).closest(".max-w-xl"),
  ).toBeNull();
});

/** What deleting the account takes with it, as the server counts it. */
const deletionImpact = () =>
  http.get("/api/v1/accounts/:id/deletion", ({ params }) =>
    HttpResponse.json({
      account_id: params.id,
      display_name: "Kraken",
      items: [
        { key: "holdings", count: 2 },
        { key: "investment_entries", count: 5 },
      ],
    }),
  );

test("Disconnect's Delete choice lists what goes, asks for the name, deletes the account, and focus goes to the next line", async () => {
  let removed: string | null = null;
  let forgotten = false;
  const second = { ...kraken, id: "k2", display_name: "Kraken 2" };
  const { user, list } = show([kraken, second]);
  server.use(
    deletionImpact(),
    http.delete("/api/v1/accounts/:id", ({ request, params }) => {
      removed = `${params.id as string}${new URL(request.url).search}`;
      list.current = [second];
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete("/api/v1/investments/kraken/:id", () => {
      forgotten = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await choose(user, "Kraken", "Disconnect");
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("radio", {
      name: /^Delete the account and its coins/,
    }),
  );
  const confirm = within(dialog).getByRole("button", {
    name: "Disconnect and delete",
  });
  expect(confirm).toHaveClass("bg-danger");
  expect(confirm).toBeDisabled();
  await within(dialog).findByText(/Deleting it also removes/);
  const field = within(dialog).getByRole("textbox");
  await waitFor(() => expect(field).toHaveFocus());
  await user.type(field, "Kraken 2");
  expect(confirm).toBeDisabled();
  await user.clear(field);
  await user.type(field, "kraken");
  await user.click(confirm);
  expect(
    await screen.findByText("Disconnected and deleted Kraken."),
  ).toBeInTheDocument();
  // The account's own delete, which takes its key with it: no separate disconnect.
  expect(removed).toBe("k1?confirm_name=kraken");
  expect(forgotten).toBe(false);
  await waitFor(() =>
    expect(screen.getByText("Kraken 2", { selector: "p" })).toHaveFocus(),
  );
  expect(within(await lines()).getAllByRole("listitem")).toHaveLength(1);
});

test("a disconnected line's Delete account opens the account's delete; with no line after it, focus goes to Add another key", async () => {
  let removed: string | null = null;
  const gone = {
    ...kraken,
    id: "k2",
    display_name: "Old Kraken",
    connection_status: "revoked",
  };
  const { user, list } = show([kraken, gone]);
  server.use(
    deletionImpact(),
    http.delete("/api/v1/accounts/:id", ({ params }) => {
      removed = params.id as string;
      list.current = [kraken];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await choose(user, "Old Kraken", "Delete");
  const dialog = await screen.findByRole("dialog", {
    name: "Delete Old Kraken?",
  });
  await within(dialog).findByText(/Deleting it also removes/);
  await user.type(within(dialog).getByRole("textbox"), "Old Kraken");
  await user.click(within(dialog).getByRole("button", { name: /^Delete/ }));
  await waitFor(() => expect(removed).toBe("k2"));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Add another key" }),
    ).toHaveFocus(),
  );
});

test("deleting the last Kraken account leaves the first form, focused on its API key field", async () => {
  const gone = { ...kraken, connection_status: "revoked" };
  const { user, list } = show([gone]);
  server.use(
    deletionImpact(),
    http.delete("/api/v1/accounts/:id", () => {
      list.current = [];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await choose(user, "Kraken", "Delete");
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(/Deleting it also removes/);
  await user.type(within(dialog).getByRole("textbox"), "Kraken");
  await user.click(within(dialog).getByRole("button", { name: /^Delete/ }));
  await form();
  await waitFor(() => expect(keyField()).toHaveFocus());
});

// Archived Kraken accounts: their own section at the bottom of the card

const ARCHIVED_AT = "2026-10-01T10:00:00Z";
// Archived since archiving forgets the key: disconnected.
const archivedOld = {
  ...kraken,
  id: "k-old",
  display_name: "Old Kraken",
  connection_status: "revoked",
  archived_at: ARCHIVED_AT,
};
// Archived with its key still there (before archiving forgot keys, or a key put on it since).
const archivedKeyed = {
  ...kraken,
  id: "k-kept",
  display_name: "Kraken 3",
  archived_at: ARCHIVED_AT,
};
const archivedCash = {
  ...kraken,
  id: "m-old",
  kind: "manual",
  manual_kind: "cash",
  connection_status: null,
  display_name: "Old cash",
  archived_at: ARCHIVED_AT,
};

/** The Archived section's summary, once it is there. */
const archivedSummary = (count: number) =>
  screen.findByText(`Archived · ${count}`, { selector: "summary *" });

async function openArchived(
  user: ReturnType<typeof userEvent.setup>,
  count: number,
) {
  await user.click(await archivedSummary(count));
  return screen.getByRole("list", { name: "Archived Kraken accounts" });
}

test("with no archived Kraken account there is no Archived section, whatever else is archived", async () => {
  show([kraken, archivedCash]);
  await lines();
  expect(screen.queryByText(/^Archived/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("list", { name: "Archived Kraken accounts" }),
  ).not.toBeInTheDocument();
});

test("archived Kraken accounts sit in a collapsed Archived section at the bottom of the card, counted", async () => {
  const { user } = show([kraken, archivedOld, archivedKeyed, archivedCash]);
  const summary = (await archivedSummary(2)).closest("summary")!;
  const details = summary.closest("details")!;
  expect(details).not.toHaveAttribute("open");
  // Below the key lines and Add another key: never above what is clicked most.
  const addAnother = screen.getByRole("button", { name: "Add another key" });
  expect(
    addAnother.compareDocumentPosition(details) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The archived accounts are not key lines.
  expect(within(await lines()).getAllByRole("listitem")).toHaveLength(1);

  const archived = await openArchived(user, 2);
  expect(details).toHaveAttribute("open");
  const items = within(archived).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  const [old, keyed] = items as [HTMLElement, HTMLElement];
  expect(within(old).getByText("Old Kraken")).toBeInTheDocument();
  expect(within(old).getByText("Archived")).toBeInTheDocument();
  expect(within(old).getByText("Not syncing")).toBeInTheDocument();
  // Restore, the one action shown, is the way back; ⋯ sits outermost.
  expect(
    within(old)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label")),
  ).toEqual(["Restore Old Kraken", "More actions for Old Kraken"]);
  expect(
    within(old).getByRole("button", { name: "Restore Old Kraken" }),
  ).toHaveTextContent("Restore");
  expect(await menuOf(user, "Old Kraken")).toEqual(["Delete"]);
  // One still holding a key can have it forgotten too.
  expect(
    within(keyed).getByRole("button", { name: "Restore Kraken 3" }),
  ).toBeInTheDocument();
  expect(await menuOf(user, "Kraken 3")).toEqual(["Disconnect", "Delete"]);
  // Only Kraken accounts: an archived cash account stays on Accounts.
  expect(within(archived).queryByText("Old cash")).not.toBeInTheDocument();
});

test("the Delete item is set apart and in the danger colour", async () => {
  const { user } = show([kraken]);
  await user.click(await more("Kraken"));
  const menu = screen.getByRole("menu");
  expect(within(menu).getByRole("separator")).toBeInTheDocument();
  expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveClass(
    "text-danger",
  );
  expect(
    within(menu).getByRole("menuitem", { name: "Archive" }),
  ).not.toHaveClass("text-danger");
});

test("the ⋯ menu opens from the keyboard and Escape gives focus back to it", async () => {
  const { user } = show([kraken]);
  const trigger = await more("Kraken");
  trigger.focus();
  await user.keyboard("{ArrowDown}");
  await waitFor(() =>
    expect(screen.getByRole("menuitem", { name: "Disconnect" })).toHaveFocus(),
  );
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Archive" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
});

/** The archive, as the server does it: archived, its key forgotten. */
function archiving(list: { current: unknown[] }, posted: string[]) {
  return http.post("/api/v1/accounts/:id/archive", ({ params }) => {
    posted.push(params.id as string);
    list.current = list.current.map((a) =>
      (a as { id: string }).id === params.id
        ? {
            ...(a as object),
            archived_at: ARCHIVED_AT,
            connection_status: "revoked",
          }
        : a,
    );
    return new HttpResponse(null, { status: 204 });
  });
}

test("Archive from the menu asks first, saying the key goes; Cancel gives focus back to the ⋯", async () => {
  const posted: string[] = [];
  const { user, list } = show([kraken]);
  server.use(archiving(list, posted));
  await choose(user, "Kraken", "Archive");
  const dialog = await screen.findByRole("dialog", {
    name: "Archive Kraken?",
  });
  expect(dialog).toHaveTextContent(
    "Its history is kept, and you can restore it later. finpanel forgets its Kraken key: delete it on Kraken too.",
  );
  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  const confirm = within(dialog).getByRole("button", {
    name: "Archive account",
  });
  expect(
    cancel.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await user.click(cancel);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "More actions for Kraken" }),
    ).toHaveFocus(),
  );
  expect(posted).toEqual([]);
});

test("a disconnected line's Archive says nothing of a key", async () => {
  const { user } = show([{ ...kraken, connection_status: "revoked" }]);
  await choose(user, "Kraken", "Archive");
  const dialog = await screen.findByRole("dialog", {
    name: "Archive Kraken?",
  });
  expect(within(dialog).getByText(/restore it later/)).toHaveTextContent(
    /^Its history is kept, and you can restore it later\.$/,
  );
});

test("an archived line moves to the Archived section, still collapsed, and focus goes to the next line", async () => {
  const posted: string[] = [];
  const second = { ...kraken, id: "k2", display_name: "Kraken 2" };
  const { user, list } = show([kraken, second]);
  server.use(archiving(list, posted));
  await choose(user, "Kraken", "Archive");
  const dialog = await screen.findByRole("dialog", {
    name: "Archive Kraken?",
  });
  await user.click(
    within(dialog).getByRole("button", { name: "Archive account" }),
  );
  expect(await screen.findByText("Kraken archived")).toBeInTheDocument();
  expect(posted).toEqual(["k1"]);
  await waitFor(() =>
    expect(screen.getByText("Kraken 2", { selector: "p" })).toHaveFocus(),
  );
  const summary = (await archivedSummary(1)).closest("summary")!;
  expect(summary.closest("details")).not.toHaveAttribute("open");
  await waitFor(() =>
    expect(
      within(screen.getByRole("list", { name: "Kraken keys" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(1),
  );
});

test("archiving the last line of several focuses Add another key", async () => {
  const posted: string[] = [];
  const second = { ...kraken, id: "k2", display_name: "Kraken 2" };
  const { user, list } = show([kraken, second]);
  server.use(archiving(list, posted));
  await choose(user, "Kraken 2", "Archive");
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Archive account" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Add another key" }),
    ).toHaveFocus(),
  );
});

test("archiving the only line leaves the first form, and focus goes to the Archived summary", async () => {
  const posted: string[] = [];
  const { user, list } = show([kraken]);
  server.use(archiving(list, posted));
  await choose(user, "Kraken", "Archive");
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Archive account" }),
  );
  await form();
  await waitFor(() =>
    expect(
      screen
        .getByText("Archived · 1", { selector: "summary *" })
        .closest("summary"),
    ).toHaveFocus(),
  );
});

test("Restore brings the account back up among the keys, disconnected, with focus on its Connect again", async () => {
  let restored: string | null = null;
  const { user, list } = show([kraken, archivedOld]);
  server.use(
    http.post("/api/v1/accounts/:id/restore", ({ params }) => {
      restored = params.id as string;
      const back = { ...archivedOld, archived_at: null };
      list.current = [kraken, back];
      return HttpResponse.json(back);
    }),
  );
  const archived = await openArchived(user, 1);
  await user.click(
    within(archived).getByRole("button", { name: "Restore Old Kraken" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Connect again: Old Kraken" }),
    ).toHaveFocus(),
  );
  expect(restored).toBe("k-old");
  expect(within(await lines()).getAllByRole("listitem")).toHaveLength(2);
  // Nothing archived is left: the section goes.
  await waitFor(() =>
    expect(
      screen.queryByRole("list", { name: "Archived Kraken accounts" }),
    ).not.toBeInTheDocument(),
  );
});

test("an archived line's Delete opens the account's delete without Archive instead; focus goes to the next archived line, else the card", async () => {
  const removed: string[] = [];
  const second = { ...archivedOld, id: "k-old2", display_name: "Older Kraken" };
  const { user, list } = show([kraken, archivedOld, second]);
  server.use(
    deletionImpact(),
    http.delete("/api/v1/accounts/:id", ({ params }) => {
      removed.push(params.id as string);
      list.current = list.current.filter(
        (a) => (a as { id: string }).id !== params.id,
      );
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await openArchived(user, 2);

  // Cancelled: focus goes back to the line's ⋯.
  const trigger = await more("Old Kraken");
  await choose(user, "Old Kraken", "Delete");
  let dialog = await screen.findByRole("dialog", {
    name: "Delete Old Kraken?",
  });
  await within(dialog).findByText(/Deleting it also removes/);
  // Archived already: nothing to archive instead.
  expect(
    within(dialog).queryByRole("button", { name: "Archive instead" }),
  ).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(trigger).toHaveFocus());

  await choose(user, "Old Kraken", "Delete");
  dialog = await screen.findByRole("dialog", { name: "Delete Old Kraken?" });
  await within(dialog).findByText(/Deleting it also removes/);
  await user.type(within(dialog).getByRole("textbox"), "Old Kraken");
  await user.click(within(dialog).getByRole("button", { name: /^Delete/ }));
  await waitFor(() => expect(removed).toEqual(["k-old"]));
  await waitFor(() =>
    expect(screen.getByText("Older Kraken", { selector: "p" })).toHaveFocus(),
  );
  await archivedSummary(1);

  // The last one archived: the section goes with it, and focus goes to the card.
  await choose(user, "Older Kraken", "Delete");
  dialog = await screen.findByRole("dialog", {
    name: "Delete Older Kraken?",
  });
  await within(dialog).findByText(/Deleting it also removes/);
  await user.type(within(dialog).getByRole("textbox"), "Older Kraken");
  await user.click(within(dialog).getByRole("button", { name: /^Delete/ }));
  await waitFor(() => expect(removed).toEqual(["k-old", "k-old2"]));
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Kraken", level: 2 }),
    ).toHaveFocus(),
  );
  expect(screen.queryByText(/^Archived/)).not.toBeInTheDocument();
});

test("deleting the last archived line of several focuses the summary", async () => {
  const second = { ...archivedOld, id: "k-old2", display_name: "Older Kraken" };
  const { user, list } = show([kraken, archivedOld, second]);
  server.use(
    deletionImpact(),
    http.delete("/api/v1/accounts/:id", ({ params }) => {
      list.current = list.current.filter(
        (a) => (a as { id: string }).id !== params.id,
      );
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await openArchived(user, 2);
  await choose(user, "Older Kraken", "Delete");
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(/Deleting it also removes/);
  await user.type(within(dialog).getByRole("textbox"), "Older Kraken");
  await user.click(within(dialog).getByRole("button", { name: /^Delete/ }));
  await waitFor(() =>
    expect(
      screen
        .getByText("Archived · 1", { selector: "summary *" })
        .closest("summary"),
    ).toHaveFocus(),
  );
});

test("an archived line still holding a key forgets it with a plain confirm; then its menu offers Delete only", async () => {
  let forgotten: string | null = null;
  const { user, list } = show([kraken, archivedKeyed]);
  server.use(
    http.delete("/api/v1/investments/kraken/:id", ({ params }) => {
      forgotten = params.id as string;
      list.current = [
        kraken,
        { ...archivedKeyed, connection_status: "revoked" },
      ];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await openArchived(user, 1);
  const trigger = await more("Kraken 3");

  await choose(user, "Kraken 3", "Disconnect");
  let dialog = await screen.findByRole("dialog", {
    name: "Disconnect Kraken 3 from Kraken?",
  });
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(trigger).toHaveFocus());

  await choose(user, "Kraken 3", "Disconnect");
  dialog = await screen.findByRole("dialog", {
    name: "Disconnect Kraken 3 from Kraken?",
  });
  expect(dialog).toHaveTextContent(
    "finpanel forgets the key. Delete it on Kraken too: profile icon › Settings › Connections & API.",
  );
  // Plain: the account is archived already, so there is no choice to make about it.
  expect(within(dialog).queryByRole("radiogroup")).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(forgotten).toBe("k-kept"));
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await menuOf(user, "Kraken 3")).toEqual(["Delete"]);
});

test("while a key form is open, every other line's ⋯ and the archived lines' buttons wait", async () => {
  const second = { ...kraken, id: "k2", display_name: "Kraken 2" };
  const { user } = show([kraken, second, archivedOld, archivedKeyed]);
  await user.click(
    await screen.findByRole("button", { name: "Add another key" }),
  );
  await form();
  const archived = await openArchived(user, 2);
  for (const name of ["More actions for Kraken", "More actions for Kraken 2"])
    expect(screen.getByRole("button", { name })).toBeDisabled();
  for (const name of [
    "More actions for Old Kraken",
    "Restore Old Kraken",
    "More actions for Kraken 3",
    "Restore Kraken 3",
  ])
    expect(within(archived).getByRole("button", { name })).toBeDisabled();
});

test("with no key line, typing in the first form makes the archived lines' buttons wait, so Restore can't drop it", async () => {
  const { user } = show([archivedOld, archivedKeyed]);
  await form();
  const archived = await openArchived(user, 2);
  const buttons = () =>
    [
      "More actions for Old Kraken",
      "Restore Old Kraken",
      "More actions for Kraken 3",
      "Restore Kraken 3",
    ].map((name) => within(archived).getByRole("button", { name }));
  // An empty form holds nothing to lose: restoring the only account stays one click.
  for (const b of buttons()) expect(b).toBeEnabled();

  await user.type(keyField(), KEY);
  for (const b of buttons()) expect(b).toBeDisabled();
  await user.clear(keyField());
  await user.type(secretField(), SECRET);
  for (const b of buttons()) expect(b).toBeDisabled();
  await user.clear(secretField());
  for (const b of buttons()) expect(b).toBeEnabled();
});

test("while one archived line restores, it alone spins and the other lines wait", async () => {
  let release = () => {};
  const { user, list } = show([kraken, archivedOld, archivedKeyed]);
  server.use(
    http.post("/api/v1/accounts/:id/restore", async () => {
      await new Promise<void>((r) => (release = r));
      const back = { ...archivedOld, archived_at: null };
      list.current = [kraken, back, archivedKeyed];
      return HttpResponse.json(back);
    }),
  );
  const archived = await openArchived(user, 2);
  const restoring = within(archived).getByRole("button", {
    name: "Restore Old Kraken",
  });
  await user.click(restoring);
  await waitFor(() => expect(restoring).toHaveAttribute("aria-busy", "true"));
  for (const name of [
    "More actions for Old Kraken",
    "Restore Kraken 3",
    "More actions for Kraken 3",
  ]) {
    const b = within(archived).getByRole("button", { name });
    expect(b).toBeDisabled();
    expect(b).not.toHaveAttribute("aria-busy", "true");
  }
  release();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Connect again: Old Kraken" }),
    ).toHaveFocus(),
  );
  expect(
    screen.getByRole("button", { name: "Restore Kraken 3" }),
  ).toBeEnabled();
});
