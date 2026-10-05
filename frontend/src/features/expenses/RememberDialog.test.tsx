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
      month_shift: { months_earlier: 0, next_month_from_day: null },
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

function renderShift(
  mode: Parameters<typeof RememberDialog>[0]["mode"] = createMode(),
) {
  render(
    <TestProviders>
      <RememberDialog open onClose={() => {}} month="2026-09" mode={mode} />
    </TestProviders>,
  );
}
function captureCreate() {
  const sent: { body?: Record<string, unknown> } = {};
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.post("/api/v1/rules", async ({ request }) => {
      sent.body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(
        { rule: savedRule, applied: 0 },
        { status: 201 },
      );
    }),
  );
  return sent;
}

test("a new rule counts in the entry's own month and says so in its payload", async () => {
  const sent = captureCreate();
  const user = userEvent.setup();
  renderShift();
  expect(await screen.findByLabelText("Counts in")).toHaveValue("own");
  expect(screen.queryByLabelText("Months earlier")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("From day")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(sent.body?.month_shift).toEqual({
      months_earlier: 0,
      next_month_from_day: null,
    }),
  );
});

test("counting some months earlier sends the number of months", async () => {
  const sent = captureCreate();
  const user = userEvent.setup();
  renderShift();
  await user.selectOptions(
    await screen.findByLabelText("Counts in"),
    "earlier",
  );
  const months = screen.getByLabelText("Months earlier");
  expect(months).toHaveValue(1);
  await user.clear(months);
  await user.type(months, "2");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(sent.body?.month_shift).toEqual({
      months_earlier: 2,
      next_month_from_day: null,
    }),
  );
});

test("counting in the next month from a day sends that day", async () => {
  const sent = captureCreate();
  const user = userEvent.setup();
  renderShift();
  await user.selectOptions(await screen.findByLabelText("Counts in"), "next");
  const day = screen.getByLabelText("From day");
  expect(day).toHaveValue(28);
  await user.clear(day);
  await user.type(day, "25");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(sent.body?.month_shift).toEqual({
      months_earlier: 0,
      next_month_from_day: 25,
    }),
  );
});

test.each([
  ["earlier", "Months earlier", "13", "Enter a whole number from 1 to 12."],
  ["earlier", "Months earlier", "1.5", "Enter a whole number from 1 to 12."],
  ["earlier", "Months earlier", "", "Enter a whole number from 1 to 12."],
  ["next", "From day", "1", "Enter a day from 2 to 31."],
  ["next", "From day", "32", "Enter a day from 2 to 31."],
])(
  "%s with %j is refused inline and Save is disabled",
  async (choice, label, typed, message) => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    );
    renderShift();
    await user.selectOptions(await screen.findByLabelText("Counts in"), choice);
    const field = screen.getByLabelText(label);
    await user.clear(field);
    if (typed) await user.type(field, typed);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save rule" })).toBeDisabled();
  },
);

test.each([
  [
    "earlier",
    "Months earlier",
    "1",
    { months_earlier: 1, next_month_from_day: null },
  ],
  [
    "earlier",
    "Months earlier",
    "12",
    { months_earlier: 12, next_month_from_day: null },
  ],
  ["next", "From day", "2", { months_earlier: 0, next_month_from_day: 2 }],
  ["next", "From day", "31", { months_earlier: 0, next_month_from_day: 31 }],
])(
  "%s with the edge value %s is accepted and sent",
  async (choice, label, typed, shift) => {
    const sent = captureCreate();
    const user = userEvent.setup();
    renderShift();
    await user.selectOptions(await screen.findByLabelText("Counts in"), choice);
    const field = screen.getByLabelText(label);
    await user.clear(field);
    await user.type(field, typed);
    const save = screen.getByRole("button", { name: "Save rule" });
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(sent.body?.month_shift).toEqual(shift));
  },
);

test.each([
  ["earlier", "Months earlier", "Enter a whole number from 1 to 12."],
  ["next", "From day", "Enter a day from 2 to 31."],
])("%s with 0 is refused", async (choice, label, message) => {
  const user = userEvent.setup();
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
  );
  renderShift();
  await user.selectOptions(await screen.findByLabelText("Counts in"), choice);
  const field = screen.getByLabelText(label);
  await user.clear(field);
  await user.type(field, "0");
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save rule" })).toBeDisabled();
});

test("an invalid shift never reaches the preview: it asks with no shift", async () => {
  const previews: { month_shift?: unknown }[] = [];
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      previews.push((await request.json()) as never);
      return HttpResponse.json(preview);
    }),
  );
  const user = userEvent.setup();
  renderShift();
  await user.selectOptions(
    await screen.findByLabelText("Counts in"),
    "earlier",
  );
  const months = screen.getByLabelText("Months earlier");
  await user.clear(months);
  await user.type(months, "13");
  expect(
    await screen.findByText("Enter a whole number from 1 to 12."),
  ).toBeInTheDocument();
  await waitFor(() => expect(previews.length).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 400));
  // Half-typed numbers that are valid on the way ("1" before "13") may be asked about; the
  // refused 13 never is, and the last request carries no shift.
  for (const p of previews)
    expect(
      (p.month_shift as { months_earlier: number }).months_earlier,
    ).toBeLessThanOrEqual(1);
  expect(previews.at(-1)?.month_shift).toEqual({
    months_earlier: 0,
    next_month_from_day: null,
  });
});

test("an offered shift is sent as no shift once the action is not a category", async () => {
  const sent = captureCreate();
  const user = userEvent.setup();
  renderShift();
  await user.selectOptions(
    await screen.findByLabelText("Counts in"),
    "earlier",
  );
  await user.selectOptions(screen.getByLabelText("Category"), "exclude");
  expect(screen.queryByLabelText("Counts in")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(sent.body?.month_shift).toEqual({
      months_earlier: 0,
      next_month_from_day: null,
    }),
  );
});

test("editing a rule that counts months earlier opens with that choice", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
  );
  renderShift({
    kind: "edit",
    rule: {
      ...savedRule,
      month_shift: { months_earlier: 2, next_month_from_day: null },
    },
  });
  expect(await screen.findByLabelText("Counts in")).toHaveValue("earlier");
  expect(screen.getByLabelText("Months earlier")).toHaveValue(2);
});

test("editing a rule that counts in the next month opens with its day", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
  );
  renderShift({
    kind: "edit",
    rule: {
      ...savedRule,
      month_shift: { months_earlier: 0, next_month_from_day: 26 },
    },
  });
  expect(await screen.findByLabelText("Counts in")).toHaveValue("next");
  expect(screen.getByLabelText("From day")).toHaveValue(26);
});

test("the preview carries the shift and says how many entries would move", async () => {
  const previews: { month_shift?: unknown }[] = [];
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      previews.push((await request.json()) as never);
      return HttpResponse.json({ ...preview, moves_month: 3 });
    }),
  );
  const user = userEvent.setup();
  renderShift();
  expect(
    await screen.findByText("3 entries would count in a different month"),
  ).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Counts in"), "next");
  await waitFor(() =>
    expect(previews.at(-1)?.month_shift).toEqual({
      months_earlier: 0,
      next_month_from_day: 28,
    }),
  );
});

test("the preview says nothing about months when no entry would move", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () =>
      HttpResponse.json({ ...preview, moves_month: 0 }),
    ),
  );
  renderShift();
  await screen.findByText(/Matches 23 entries/);
  expect(screen.queryByText(/different month/)).not.toBeInTheDocument();
});

test("one entry would count in a different month", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () =>
      HttpResponse.json({ ...preview, moves_month: 1 }),
    ),
  );
  renderShift();
  expect(
    await screen.findByText("1 entry would count in a different month"),
  ).toBeInTheDocument();
});
