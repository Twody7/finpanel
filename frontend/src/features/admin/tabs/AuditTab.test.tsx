import { render, screen, fireEvent } from "@testing-library/react";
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
