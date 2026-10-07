import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsList } from "./AccountsList";

const account = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Example Bank",
  connection_status: "active",
  display_name: "Current account",
  provider_name: null,
  product: null,
  iban_tail: "4821",
  currency: "EUR",
  manual_kind: null,
  include_in_totals: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 10,
  balance: null,
};
const savings = {
  ...account,
  id: "a2",
  display_name: "Savings",
  iban_tail: "9930",
};
const old = {
  ...account,
  id: "a3",
  display_name: "Joint",
  iban_tail: "1111",
  archived_at: "2026-09-01T00:00:00Z",
};
const connection = {
  id: "c1",
  aspsp_name: "Example Bank",
  aspsp_country: "PT",
  status: "active",
  valid_until: "2027-12-12T00:00:00Z",
  authorized_at: "2026-09-14T10:00:00Z",
  account_count: 2,
  last_error: null,
};

type Seen = { url: URL | null };

function show(
  accounts: unknown[],
  connections: unknown[],
  archived: unknown[] = accounts,
) {
  server.use(
    http.get("/api/v1/accounts", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("include_archived") === "true"
          ? archived
          : accounts,
      ),
    ),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json(connections),
    ),
    http.get("/api/v1/accounts/:id/deletion", ({ params }) => {
      const per: Record<string, { key: string; count: number }[]> = {
        a1: [
          { key: "transactions", count: 1000 },
          { key: "plan_role", count: 1 },
        ],
        a2: [{ key: "transactions", count: 234 }],
        a3: [{ key: "transactions", count: 5 }],
      };
      return HttpResponse.json({
        account_id: params.id,
        display_name: "x",
        items: per[String(params.id)] ?? [],
      });
    }),
  );
  render(<AccountsList onManage={() => {}} highlightConnectionId={null} />, {
    wrapper: TestProviders,
  });
}

function captureDelete(seen: Seen) {
  server.use(
    http.delete("/api/v1/banking/connections/:id", ({ request }) => {
      seen.url = new URL(request.url);
      return new HttpResponse(null, { status: 204 });
    }),
  );
}

test("the header button says Disconnect and names its bank, and Remove is gone", async () => {
  show([account], [connection]);
  expect(
    await screen.findByRole("button", { name: "Disconnect Example Bank" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /remove/i }),
  ).not.toBeInTheDocument();
});

test("keeping the accounts is the default and sends no delete flag", async () => {
  const seen: Seen = { url: null };
  captureDelete(seen);
  show([account, savings], [connection]);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Disconnect Example Bank" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Disconnect Example Bank?",
  });
  expect(
    within(dialog).getByRole("radio", { name: /keep the accounts/i }),
  ).toBeChecked();
  await user.click(
    within(dialog).getByRole("button", { name: /^disconnect$/i }),
  );
  expect(
    await screen.findByText(
      "Disconnected from Example Bank. Its accounts keep their history.",
    ),
  ).toBeInTheDocument();
  expect(seen.url?.searchParams.has("delete_accounts")).toBe(false);
  expect(seen.url?.pathname).toBe("/api/v1/banking/connections/c1");
});

test("choosing Delete sums what goes across every account, archived included", async () => {
  show([account, savings], [connection], [account, savings, old]);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Disconnect Example Bank" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Disconnect Example Bank?",
  });
  expect(
    await within(dialog).findByText("What happens to its 3 accounts?"),
  ).toBeInTheDocument();
  await user.click(
    within(dialog).getByRole("radio", { name: /delete the accounts/i }),
  );
  expect(
    await within(dialog).findByText(
      "Deleting Current account, Savings, and Joint (archived) also removes:",
    ),
  ).toBeInTheDocument();
  expect(within(dialog).getByText("1,239 transactions")).toBeInTheDocument();
  expect(
    within(dialog).getByText(/Current account's role in the Monthly plan/i),
  ).toBeInTheDocument();
  const confirm = within(dialog).getByRole("button", {
    name: /^disconnect and delete$/i,
  });
  expect(confirm).toBeDisabled();
  await waitFor(() =>
    expect(
      within(dialog).getByRole("textbox", {
        name: /type example bank to confirm/i,
      }),
    ).toHaveFocus(),
  );
  await user.keyboard("example bank");
  expect(confirm).toBeEnabled();
});

test("the delete path sends the flag and the bank name, then says how many went", async () => {
  const seen: Seen = { url: null };
  captureDelete(seen);
  show([account, savings], [connection], [account, savings, old]);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Disconnect Example Bank" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Disconnect Example Bank?",
  });
  await user.click(
    await within(dialog).findByRole("radio", { name: /delete the accounts/i }),
  );
  await within(dialog).findByText("1,239 transactions");
  await user.type(
    within(dialog).getByRole("textbox", {
      name: /type example bank to confirm/i,
    }),
    "Example Bank",
  );
  await user.click(
    within(dialog).getByRole("button", { name: /^disconnect and delete$/i }),
  );
  expect(
    await screen.findByText(
      "Disconnected from Example Bank and deleted 3 accounts.",
    ),
  ).toBeInTheDocument();
  expect(seen.url?.searchParams.get("delete_accounts")).toBe("true");
  expect(seen.url?.searchParams.get("confirm_name")).toBe("Example Bank");
});

test("a failed disconnect stays in the dialog", async () => {
  server.use(
    http.delete("/api/v1/banking/connections/:id", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/confirm-name-mismatch",
          title: "Name does not match",
          status: 422,
          detail: "Type the name exactly as shown to confirm the deletion.",
        },
        { status: 422 },
      ),
    ),
  );
  show([account], [connection]);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Disconnect Example Bank" }),
  );
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: /^disconnect$/i }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    /exactly as shown/i,
  );
});

const revoked = { ...connection, status: "revoked" };
const gone = { ...account, connection_status: "revoked" };

test("a disconnected connection reads as disconnected: no sync, no tick, Reconnect stays", async () => {
  show([gone], [revoked]);
  await screen.findByRole("heading", { name: "Example Bank" });
  expect(
    await screen.findByText(/these accounts no longer update/i),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sync all/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sync current account now/i }),
  ).not.toBeInTheDocument();
  const row = (
    await screen.findByDisplayValue("Current account")
  ).closest<HTMLElement>('[role="row"]')!;
  expect(within(row).getByText("Disconnected")).toBeInTheDocument();
  expect(within(row).getByText(/last synced/i)).toBeInTheDocument();
  expect(within(row).queryByText(/^synced /i)).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^reconnect$/i }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /^disconnect example bank$/i }),
  ).not.toBeInTheDocument();
});

test("Delete accounts on a disconnected connection skips the choice", async () => {
  const seen: Seen = { url: null };
  captureDelete(seen);
  show([gone], [revoked]);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", {
      name: "Delete the accounts from Example Bank",
    }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Delete the accounts from Example Bank?",
  });
  expect(within(dialog).queryByRole("radio")).not.toBeInTheDocument();
  await user.type(
    await within(dialog).findByRole("textbox", {
      name: /type example bank to confirm/i,
    }),
    "Example Bank",
  );
  await user.click(
    within(dialog).getByRole("button", { name: /^delete accounts$/i }),
  );
  expect(
    await screen.findByText("Deleted 1 account from Example Bank."),
  ).toBeInTheDocument();
  expect(seen.url?.searchParams.get("delete_accounts")).toBe("true");
});

test("a disconnected connection with no active accounts left renders no card", async () => {
  show([], [revoked], [old]);
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: "Example Bank" }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.queryByText(/didn't share any accounts/i),
  ).not.toBeInTheDocument();
});

const refused = () =>
  HttpResponse.json(
    {
      type: "https://finpanel.dev/problems/redirect-not-allowed",
      title: "Redirect URL not allowed",
      status: 409,
      detail: "Enable Banking doesn't allow finpanel's callback address.",
      callback_url: "https://finpanel.example/api/v1/banking/callback",
    },
    { status: 409 },
  );

test("a refused callback address shows inside the card that asked, with no toast, and clears on retry", async () => {
  let calls = 0;
  server.use(
    http.post("/api/v1/banking/connections/:id/reconnect", () => {
      calls += 1;
      return calls === 1
        ? refused()
        : HttpResponse.json({ url: "https://bank.example/x" });
    }),
  );
  vi.stubGlobal("location", { ...window.location, assign: vi.fn() });
  show([account], [{ ...connection, valid_until: "2026-10-20T00:00:00Z" }]);
  const user = userEvent.setup();
  const reconnect = await screen.findAllByRole("button", {
    name: /^reconnect$/i,
  });
  await user.click(reconnect[0]!);
  const alert = await screen.findByText(
    "Enable Banking refused this server's callback address",
  );
  // Inside the card that asked, below its header.
  expect(
    alert.closest("div[class*='border']")?.parentElement?.textContent,
  ).toContain("Example Bank");
  expect(
    await screen.findByText("https://finpanel.example/api/v1/banking/callback"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: /open integrations/i }),
  ).toHaveAttribute("href", "/admin/integrations");
  // The alert is the only announcement: no toast repeats the detail.
  expect(
    screen.queryByText(/doesn't allow finpanel's callback/i),
  ).not.toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: /^reconnect$/i })[0]!);
  await waitFor(() =>
    expect(
      screen.queryByText(
        "Enable Banking refused this server's callback address",
      ),
    ).not.toBeInTheDocument(),
  );
});

test("any other reconnect failure still raises a toast", async () => {
  server.use(
    http.post("/api/v1/banking/connections/:id/reconnect", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/provider-unavailable",
          title: "x",
          status: 502,
          detail: "The bank could not be reached.",
        },
        { status: 502 },
      ),
    ),
  );
  show([account], [connection]);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^reconnect$/i }));
  expect(
    await screen.findByText("The bank could not be reached."),
  ).toBeInTheDocument();
});

async function openDelete(archivedHandler: Parameters<typeof server.use>[0]) {
  server.use(
    http.get("/api/v1/accounts/:id/deletion", ({ params }) =>
      HttpResponse.json({
        account_id: params.id,
        display_name: "x",
        items: [{ key: "transactions", count: 1 }],
      }),
    ),
  );
  show([account], [connection]);
  // Registered after show() so it wins for the archived request only.
  server.use(archivedHandler);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Disconnect Example Bank" }),
  );
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("radio", { name: /delete the accounts/i }),
  );
  return { user, dialog };
}

const archivedOnly = (respond: () => Promise<Response> | Response) =>
  http.get("/api/v1/accounts", ({ request }) => {
    if (new URL(request.url).searchParams.get("include_archived") !== "true") {
      return HttpResponse.json([account]);
    }
    return respond();
  });

test("Delete stays disabled while the archived accounts are still loading", async () => {
  const { user, dialog } = await openDelete(
    archivedOnly(() => new Promise<Response>(() => {})),
  );
  await user.type(
    within(dialog).getByRole("textbox", {
      name: /type example bank to confirm/i,
    }),
    "Example Bank",
  );
  expect(
    within(dialog).getByRole("button", { name: /^disconnect and delete$/i }),
  ).toBeDisabled();
});

test("if the archived accounts fail to load, Delete is disabled and Check again is offered", async () => {
  const { user, dialog } = await openDelete(
    archivedOnly(() =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/x",
          title: "x",
          status: 500,
          detail: "Archived list unavailable.",
        },
        { status: 500 },
      ),
    ),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    /archived list unavailable/i,
  );
  await user.type(
    within(dialog).getByRole("textbox", {
      name: /type example bank to confirm/i,
    }),
    "Example Bank",
  );
  expect(
    within(dialog).getByRole("button", { name: /^disconnect and delete$/i }),
  ).toBeDisabled();
  expect(
    within(dialog).getByRole("button", { name: /check again/i }),
  ).toBeInTheDocument();
});
