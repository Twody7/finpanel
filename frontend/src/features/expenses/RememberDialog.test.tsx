import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { txn } from "./fixtures";
import { RememberDialog } from "./RememberDialog";

const row = txn({
  id: "t1",
  counterparty_name: "CORNER GROCER BRAGA 4421",
  description: "CORNER GROCER BRAGA 4421",
});
const preview = {
  pattern: "corner grocer",
  matches: 23,
  unsorted_in_month: 4,
  samples: [],
  already_sorted: 2,
  already_sorted_samples: [],
  overlaps: [{ id: "r9", pattern: "corner" }],
};

test("prefills the pattern, previews it live and saves a rule", async () => {
  const previews: unknown[] = [];
  let created: unknown;
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      previews.push(await request.json());
      return HttpResponse.json(preview);
    }),
    http.post("/api/v1/rules", async ({ request }) => {
      created = await request.json();
      return HttpResponse.json(
        {
          rule: {
            id: "r1",
            pattern: "corner grocer",
            action: "categorise",
            category_ids: ["c-food"],
            is_recurring: false,
            enabled: true,
            paused: false,
            matched_this_year: 23,
            last_match: "2026-09-27",
            created_at: "2026-09-30T00:00:00Z",
          },
          applied: 4,
        },
        { status: 201 },
      );
    }),
  );
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={{
          kind: "create",
          row,
          outcome: { kind: "category", category_id: "c-food" },
        }}
      />
    </TestProviders>,
  );
  const pattern = await screen.findByLabelText(
    "Matches when the description contains",
  );
  expect(pattern).toHaveValue("corner grocer braga");
  await user.clear(pattern);
  await user.type(pattern, "corner grocer");
  expect(
    await screen.findByText(
      "Matches 23 entries in the last 12 months · 4 to categorise in September",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/2 already categorised differently — they won’t change/),
  ).toBeInTheDocument();
  expect(screen.getByText(/Overlaps the rule “corner”/)).toBeInTheDocument();
  const buttons = screen.getAllByRole("button");
  expect(buttons.at(-1)).toHaveTextContent("Save rule");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(created).toMatchObject({
      pattern: "corner grocer",
      action: "categorise",
      category_ids: ["c-food"],
      apply: true,
    }),
  );
  expect(
    await screen.findByText(/Rule saved · applied to 4 other entries/),
  ).toBeInTheDocument();
});

test("offering another category turns the rule into a shortlist", async () => {
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={{
          kind: "create",
          row,
          outcome: { kind: "category", category_id: "c-health" },
        }}
      />
    </TestProviders>,
  );
  await user.click(
    await screen.findByRole("button", { name: "+ Offer another category" }),
  );
  expect(screen.getAllByLabelText(/^Category/)).toHaveLength(2);
});

const savedRule = {
  id: "r1",
  pattern: "corner grocer",
  action: "categorise" as const,
  category_ids: ["c-food"],
  is_recurring: false,
  enabled: true,
  paused: false,
  matched_this_year: 23,
  last_match: "2026-09-27",
  created_at: "2026-09-30T00:00:00Z",
  month_shift: { months_earlier: 0, next_month_from_day: null },
};
const createMode = (category_id = "c-food") =>
  ({
    kind: "create",
    row,
    outcome: { kind: "category", category_id },
  }) as const;

test("a failed save shows its message inside the dialog and keeps it open", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.post("/api/v1/rules", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "Conflict",
          status: 409,
          detail: "A rule with this pattern already exists",
        },
        { status: 409 },
      ),
    ),
  );
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={onClose}
        month="2026-09"
        mode={createMode()}
      />
    </TestProviders>,
  );
  await user.click(await screen.findByRole("button", { name: "Save rule" }));
  const dialog = screen.getByRole("dialog");
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("A rule with this pattern already exists");
  expect(onClose).not.toHaveBeenCalled();
  await user.type(
    screen.getByLabelText("Matches when the description contains"),
    "x",
  );
  expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
});

test("editing a rule patches it and previews without counting the rule itself", async () => {
  const previews: { exclude_rule_id?: string | null }[] = [];
  let patched: unknown;
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      previews.push((await request.json()) as never);
      return HttpResponse.json(preview);
    }),
    http.patch("/api/v1/rules/r1", async ({ request }) => {
      patched = await request.json();
      return HttpResponse.json({ rule: savedRule, applied: 0 });
    }),
  );
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={{ kind: "edit", rule: savedRule }}
      />
    </TestProviders>,
  );
  const pattern = await screen.findByLabelText(
    "Matches when the description contains",
  );
  expect(pattern).toHaveValue("corner grocer");
  await waitFor(() => expect(previews.length).toBeGreaterThan(0));
  expect(previews[0]?.exclude_rule_id).toBe("r1");
  await user.type(pattern, " braga");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(patched).toEqual({
      pattern: "corner grocer braga",
      action: "categorise",
      category_ids: ["c-food"],
      is_recurring: false,
      apply: true,
    }),
  );
});

test("the toast's View action goes to the rule's entries", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.post("/api/v1/rules", () =>
      HttpResponse.json({ rule: savedRule, applied: 4 }, { status: 201 }),
    ),
  );
  const navigate = vi.fn();
  const user = userEvent.setup();
  render(
    <TestProviders navigate={navigate}>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={createMode()}
      />
    </TestProviders>,
  );
  await user.click(await screen.findByRole("button", { name: "Save rule" }));
  await user.click(await screen.findByRole("button", { name: "View" }));
  const call = navigate.mock.calls[0]?.[0] as {
    search: (p: Record<string, unknown>) => unknown;
  };
  expect(call.search({ month: "2026-09" })).toEqual({
    month: "2026-09",
    view: "rule",
    rule: "r1",
  });
});

test("another category can be offered up to nine times, then the button goes", async () => {
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={createMode()}
      />
    </TestProviders>,
  );
  const more = () =>
    screen.queryByRole("button", { name: "+ Offer another category" });
  for (let n = 1; n < 9; n++) {
    await user.click(await screen.findByRole("button", { name: /Offer/ }));
  }
  expect(screen.getAllByLabelText(/^Category/)).toHaveLength(9);
  expect(more()).not.toBeInTheDocument();
});

test("only the final pattern is previewed after quick typing, and nothing for an empty one", async () => {
  const previews: { pattern: string }[] = [];
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      previews.push((await request.json()) as never);
      return HttpResponse.json(preview);
    }),
  );
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={createMode()}
      />
    </TestProviders>,
  );
  const pattern = await screen.findByLabelText(
    "Matches when the description contains",
  );
  await screen.findByText(/Matches 23 entries/);
  previews.length = 0;
  await user.clear(pattern);
  await user.type(pattern, "edp");
  await waitFor(() => expect(previews.map((p) => p.pattern)).toEqual(["edp"]));
  await user.clear(pattern);
  await waitFor(() =>
    expect(screen.queryByText(/Matches 23 entries/)).not.toBeInTheDocument(),
  );
  expect(previews.map((p) => p.pattern)).toEqual(["edp"]);
});

test("opens with the caret at the end of the pattern and Enter saves the rule", async () => {
  let created: unknown;
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.post("/api/v1/rules", async ({ request }) => {
      created = await request.json();
      return HttpResponse.json(
        { rule: savedRule, applied: 0 },
        { status: 201 },
      );
    }),
  );
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={createMode()}
      />
    </TestProviders>,
  );
  const pattern = await screen.findByLabelText(
    "Matches when the description contains",
  );
  expect(pattern).toHaveFocus();
  expect(pattern).toHaveProperty("selectionStart", "corner grocer braga".length);
  expect(pattern).toHaveProperty("selectionEnd", "corner grocer braga".length);
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(created).toMatchObject({ pattern: "corner grocer braga" }),
  );
});

test("preview sample rows use short dates and household-locale money", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () =>
      HttpResponse.json({
        ...preview,
        samples: [
          {
            id: "s1",
            effective_date: "2026-09-29",
            description: "CORNER GROCER",
            amount: "-1234.5000",
            currency: "EUR",
            classification: null,
            category_id: null,
          },
        ],
      }),
    ),
  );
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={createMode()}
      />
    </TestProviders>,
  );
  const item = await screen.findByText(/CORNER GROCER/);
  expect(item).toHaveTextContent(/^29 Sept? · CORNER GROCER · /);
  expect(item.textContent).not.toContain("2026-09-29");
  expect(item.textContent).toMatch(/1,234\.50/);
});

test("editing a rule from a re-assigned row starts from the category just chosen", async () => {
  let patched: unknown;
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.patch("/api/v1/rules/r1", async ({ request }) => {
      patched = await request.json();
      return HttpResponse.json({ rule: savedRule, applied: 0 });
    }),
  );
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={{
          kind: "edit",
          rule: { ...savedRule, category_ids: ["c-food", "c-rent"] },
          outcome: { kind: "category", category_id: "c-rent" },
        }}
      />
    </TestProviders>,
  );
  expect(
    await screen.findByLabelText("Matches when the description contains"),
  ).toHaveValue("corner grocer");
  // The chosen category leads; the rule's other suggestion stays behind it.
  await waitFor(() =>
    expect(screen.getByLabelText("Category")).toHaveValue("c:c-rent"),
  );
  expect(screen.getByLabelText("Category 2")).toHaveValue("c-food");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(patched).toMatchObject({
      pattern: "corner grocer",
      action: "categorise",
      category_ids: ["c-rent", "c-food"],
    }),
  );
});
