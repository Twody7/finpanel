import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CATEGORIES, counts, page, txn } from "@/features/expenses/fixtures";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { ToSort } from "./ToSort";

function show(
  byMonth: Record<string, ReturnType<typeof txn>[]>,
  latest: string | null = null,
) {
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const url = new URL(request.url);
      expect(url.searchParams.get("view")).toBe("triage");
      const month = url.searchParams.get("month")!;
      asked.push(month);
      return HttpResponse.json(page(byMonth[month] ?? []));
    }),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ latest_unsorted_month: latest })),
    ),
  );
  render(
    <TestProviders>
      <ToSort month="2026-09" categories={CATEGORIES} />
    </TestProviders>,
  );
  return asked;
}

test("lists the month's first five entries to sort and links to the rest", async () => {
  const rows = Array.from({ length: 7 }, (_, i) =>
    txn({ description: `Shop ${i}` }),
  );
  show({ "2026-09": rows }, "2026-09");
  expect(await screen.findByText("Shop 0")).toBeInTheDocument();
  expect(screen.getByText("Shop 4")).toBeInTheDocument();
  expect(screen.queryByText("Shop 5")).not.toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: /to categorise/i }),
  ).toHaveTextContent("7");
  expect(
    screen.getByRole("link", { name: /2 more to categorise/i }),
  ).toHaveAttribute("href", "/expenses?month=2026-09&view=triage");
  expect(
    screen.getByRole("link", { name: /categorise in expenses/i }),
  ).toHaveAttribute("href", "/expenses?month=2026-09&view=triage");
  // A single transaction's amount is never hidden: sorting needs it.
  expect(screen.getAllByText("−€42.10")).toHaveLength(5);
});

test("a sorted month falls back to the latest month that still has entries to sort", async () => {
  const asked = show(
    { "2026-07": [txn({ description: "Old shop" })] },
    "2026-07",
  );
  expect(await screen.findByText("Old shop")).toBeInTheDocument();
  expect(asked).toContain("2026-07");
  expect(
    screen.getByRole("link", { name: /categorise in expenses/i }),
  ).toHaveAttribute("href", "/expenses?month=2026-07&view=triage");
  // The month on show is named, so July's entries are not mistaken for September's.
  expect(screen.getByText("July 2026")).toBeInTheDocument();
});

test("nothing to sort anywhere is a quiet success, not an empty list", async () => {
  show({});
  expect(
    await screen.findByText("Everything in September is categorised"),
  ).toBeInTheDocument();
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

test("picking a category sorts the entry in place, with an undo", async () => {
  const row = txn({ id: "t-1", description: "Corner Grocer" });
  const sent: unknown[] = [];
  server.use(
    http.put("/api/v1/transactions/:id/triage", async ({ request, params }) => {
      sent.push({ id: params.id, body: await request.json() });
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  show({ "2026-09": [row] }, "2026-09");
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("combobox", { name: /corner grocer/i }),
  );
  await user.click(screen.getByRole("option", { name: /food/i }));
  await waitFor(() =>
    expect(sent).toEqual([
      {
        id: "t-1",
        body: { outcome: { kind: "category", category_id: "c-food" } },
      },
    ]),
  );
  // The picker now shows the outcome, and the toast offers Undo.
  expect(
    await screen.findByRole("combobox", { name: /corner grocer/i }),
  ).toHaveTextContent("Food");
  expect(await screen.findByText("Food assigned")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
});

test("the picker works from the keyboard", async () => {
  const row = txn({ id: "t-2", description: "Lidl" });
  const sent: unknown[] = [];
  server.use(
    http.put("/api/v1/transactions/:id/triage", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  show({ "2026-09": [row] }, "2026-09");
  const user = userEvent.setup();
  const picker = await screen.findByRole("combobox", { name: /lidl/i });
  picker.focus();
  await user.keyboard("{ArrowDown}");
  expect(picker).toHaveAttribute("aria-expanded", "true");
  // Typing filters; Enter picks the active option.
  await user.keyboard("ren{Enter}");
  await waitFor(() =>
    expect(sent).toEqual([
      { outcome: { kind: "category", category_id: "c-rent" } },
    ]),
  );
  expect(picker).toHaveAttribute("aria-expanded", "false");
});

test("Escape closes the picker without sorting", async () => {
  show({ "2026-09": [txn({ description: "Lidl" })] }, "2026-09");
  const user = userEvent.setup();
  const picker = await screen.findByRole("combobox", { name: /lidl/i });
  await user.click(picker);
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});
