import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditTab } from "./AuditTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

test("converts the datetime-local from filter to an ISO instant and renders the empty state", async () => {
  let receivedFrom: string | null = null;
  server.use(
    http.get("/api/v1/audit", ({ request }) => {
      receivedFrom = new URL(request.url).searchParams.get("from");
      return HttpResponse.json({ items: [], total: 0 });
    }),
  );
  render(
    <TestProviders>
      <AuditTab />
    </TestProviders>,
  );
  const fromInput = await screen.findByLabelText(/from/i);
  fireEvent.change(fromInput, { target: { value: "2026-09-07T14:30" } });

  const expected = new Date("2026-09-07T14:30").toISOString();
  await vi.waitFor(() => expect(receivedFrom).toBe(expected));
  expect(fromInput).toHaveValue("2026-09-07T14:30");
  expect(
    await screen.findByText(/no events match these filters/i),
  ).toBeInTheDocument();
});

test("the action filter is debounced and clearable", async () => {
  const actions: (string | null)[] = [];
  server.use(
    http.get("/api/v1/audit", ({ request }) => {
      actions.push(new URL(request.url).searchParams.get("action"));
      return HttpResponse.json({ items: [], total: 0 });
    }),
  );
  render(
    <TestProviders>
      <AuditTab />
    </TestProviders>,
  );
  const input = await screen.findByLabelText(/^action/i);
  expect(screen.getByText(/matches from the start/i)).toBeInTheDocument();
  // Clear filters stays mounted (disabled) rather than appearing/disappearing, so the row
  // doesn't jump as you type.
  const clearButton = screen.getByRole("button", { name: /clear filters/i });
  expect(clearButton).toBeDisabled();
  // One request per keystroke used to leave the server doing 13 searches for one word.
  for (const value of ["l", "lo", "log", "logi", "login"]) {
    fireEvent.change(input, { target: { value } });
  }
  await vi.waitFor(() => expect(actions).toContain("login"));
  expect(actions.filter((a) => a && a !== "login")).toHaveLength(0);
  expect(clearButton).toBeEnabled();

  await userEvent.setup().click(clearButton);
  expect(input).toHaveValue("");
  expect(clearButton).toBeDisabled();
});

// jsdom computes no geometry, so this only asserts structure: the old layout put the
// filter row and the table both directly on the page background in a bare `flex flex-col`
// wrapper. The new layout wraps each in the same card chrome every other tab uses.
test("the filter row and the table each sit in their own card, not bare on the page", async () => {
  render(
    <TestProviders>
      <AuditTab />
    </TestProviders>,
  );
  const actionInput = await screen.findByLabelText(/^action/i);
  const filterCard = screen.getByRole("search", { name: /filter events/i });
  expect(filterCard).toContainElement(actionInput);
  expect(filterCard).toHaveClass("rounded-lg", "border", "bg-surface");

  const tableCard = screen.getByRole("region", { name: /audit log/i });
  expect(tableCard).toContainElement(screen.getByRole("table"));
  expect(tableCard).toHaveClass("rounded-lg", "border", "bg-surface");
  expect(tableCard).not.toBe(filterCard);
});

test("the actor is You, a username, a removed person or System; a person event names its target", async () => {
  const entry = (over: Record<string, unknown>) => ({
    id: String(Math.random()),
    created_at: "2026-11-07T10:00:00Z",
    actor_user_id: null,
    actor_username: null,
    actor_removed: false,
    action: "login.success",
    target_type: "session",
    target_id: null,
    metadata: {},
    ip: null,
    ...over,
  });
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "u1",
          username: "first.person",
          totp_enabled: true,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/audit", () =>
      HttpResponse.json({
        items: [
          entry({
            actor_user_id: "u1",
            actor_username: "first.person",
            action: "user.added",
            target_type: "user",
            target_id: "u2",
            metadata: { username: "sam" },
          }),
          entry({ actor_user_id: "u3", actor_username: "alex" }),
          entry({
            actor_user_id: "u4",
            actor_username: "robin",
            actor_removed: true,
          }),
          // Gone with the host's reset-account: no username was kept.
          entry({ actor_user_id: "u5", actor_removed: true }),
          entry({ action: "backup.run", target_type: "job" }),
        ],
        total: 5,
      }),
    ),
  );
  render(
    <TestProviders>
      <AuditTab />
    </TestProviders>,
  );
  await screen.findByText("user.added");
  const rows = screen.getAllByRole("row").slice(1);
  const actor = (i: number) => within(rows[i]!).getAllByRole("cell")[2]!;
  const target = (i: number) => within(rows[i]!).getAllByRole("cell")[3]!;
  expect(actor(0)).toHaveTextContent(/^You$/);
  expect(target(0)).toHaveTextContent(/^sam$/);
  expect(actor(1)).toHaveTextContent(/^alex$/);
  expect(target(1)).toHaveTextContent(/^session$/);
  expect(actor(2)).toHaveTextContent(/^robin \(removed\)$/);
  expect(within(actor(2)).getByText("(removed)")).toHaveClass(
    "text-text-muted",
  );
  expect(actor(3)).toHaveTextContent(/^Removed person$/);
  expect(actor(4)).toHaveTextContent(/^System$/);
});
