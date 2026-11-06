import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { problem, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import type { Rule, Txn } from "./api";
import { BILL, billPayment, linkOut, txn } from "./fixtures";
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
            matched_year: 2026,
            last_match: "2026-09-27",
            created_at: "2026-09-30T00:00:00Z",
            month_shift: { months_earlier: 0, next_month_from_day: null },
            schedule: { frequency: "monthly", due_month: null },
          },
          applied: 4,
          adopted: 0,
          applied_ids: ["a1", "a2", "a3", "a4"],
          years: [{ year: 2026, applied: 4, adopted: 0, listed: 4 }],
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
    await screen.findByText("Rule saved · applied to 4 other entries in 2026"),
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
    await screen.findByRole("button", { name: "Offer another category" }),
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
  matched_year: 2026,
  last_match: "2026-09-27",
  created_at: "2026-09-30T00:00:00Z",
  month_shift: { months_earlier: 0, next_month_from_day: null },
  schedule: { frequency: "monthly" as const, due_month: null },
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
      return HttpResponse.json({
        rule: savedRule,
        applied: 0,
        adopted: 0,
        applied_ids: [],
        years: [],
      });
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
      schedule: { frequency: "monthly", due_month: null },
      label: null,
      amount: null,
    }),
  );
  // The edit's toast: it sorted nothing new, so no count and no View.
  expect(await screen.findByText("Rule saved")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /^View/ }),
  ).not.toBeInTheDocument();
});

function savedWith(body: object) {
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.post("/api/v1/rules", () =>
      HttpResponse.json(
        { rule: savedRule, adopted: 0, applied_ids: [], ...body },
        { status: 201 },
      ),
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
  return { navigate, user };
}

function viewed(navigate: ReturnType<typeof vi.fn>) {
  const call = navigate.mock.calls[0]?.[0] as {
    to: string;
    search: (p: Record<string, unknown>) => unknown;
  };
  expect(call.to).toBe("/expenses");
  return call.search({ month: "2026-09", view: "triage", year: 2024 });
}

test("the toast's View action goes to the rule's entries", async () => {
  const { navigate, user } = savedWith({
    applied: 4,
    years: [{ year: 2026, applied: 4, adopted: 0, listed: 4 }],
  });
  await user.click(await screen.findByRole("button", { name: "Save rule" }));
  expect(
    await screen.findByText("Rule saved · applied to 4 other entries in 2026"),
  ).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "View" }));
  // The rule's entries are on the Transactions tab, wherever the rule was saved from: rule
  // mode for the year the toast names, the same list the Rules tab's count opens.
  expect(viewed(navigate)).toEqual({
    month: "2026-09",
    rule: "r1",
    year: 2026,
  });
});

test("a rule that sorted only last year's entries says so, and View opens that year", async () => {
  const { navigate, user } = savedWith({
    applied: 3,
    years: [{ year: 2025, applied: 3, adopted: 0, listed: 3 }],
  });
  await user.click(await screen.findByRole("button", { name: "Save rule" }));
  expect(
    await screen.findByText("Rule saved · applied to 3 other entries in 2025"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "View" }));
  expect(viewed(navigate)).toEqual({
    month: "2026-09",
    rule: "r1",
    year: 2025,
  });
});

test("entries over several years: View names the year it opens and that list's total", async () => {
  const { navigate, user } = savedWith({
    applied: 7,
    years: [
      { year: 2026, applied: 2, adopted: 0, listed: 2 },
      { year: 2025, applied: 5, adopted: 0, listed: 5 },
    ],
  });
  await user.click(await screen.findByRole("button", { name: "Save rule" }));
  expect(
    await screen.findByText("Rule saved · applied to 7 other entries"),
  ).toBeInTheDocument();
  // The dialog's own year, though another year holds more.
  await user.click(screen.getByRole("button", { name: "View all 2 in 2026" }));
  expect(viewed(navigate)).toMatchObject({ year: 2026 });
});

test("several years without the dialog's own: View opens the year holding most", async () => {
  const { navigate, user } = savedWith({
    applied: 6,
    years: [
      { year: 2024, applied: 2, adopted: 0, listed: 2 },
      { year: 2023, applied: 4, adopted: 0, listed: 4 },
    ],
  });
  await user.click(await screen.findByRole("button", { name: "Save rule" }));
  expect(
    await screen.findByText("Rule saved · applied to 6 other entries"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "View all 4 in 2023" }));
  expect(viewed(navigate)).toMatchObject({ year: 2023 });
});

test("several years, sorted and taken over: each figure says what it counts", async () => {
  savedWith({
    applied: 4,
    adopted: 2,
    years: [
      { year: 2026, applied: 1, adopted: 1, listed: 2 },
      { year: 2025, applied: 3, adopted: 1, listed: 4 },
    ],
  });
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: "Save rule" }));
  expect(
    await screen.findByText(
      "Rule saved · applied to 4 other entries · took over 2 entries you categorised by hand",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "View all 2 in 2026" }),
  ).toBeInTheDocument();
});

test("an edit that sorts a few more: View counts the year's whole list, which it opens", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.patch("/api/v1/rules/r1", () =>
      HttpResponse.json({
        rule: savedRule,
        applied: 3,
        adopted: 0,
        applied_ids: ["a1", "a2", "a3"],
        // The rule had sorted 37 more in 2026 before this save.
        years: [{ year: 2026, applied: 3, adopted: 0, listed: 40 }],
      }),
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
        mode={{ kind: "edit", rule: savedRule }}
      />
    </TestProviders>,
  );
  await user.click(await screen.findByRole("button", { name: "Save rule" }));
  expect(
    await screen.findByText("Rule saved · applied to 3 other entries"),
  ).toBeInTheDocument();
  // Never "applied to 3 … in 2026" beside a View that opens 40.
  expect(screen.queryByText(/applied to 3 .*in 2026/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "View all 40 in 2026" }));
  expect(viewed(navigate)).toEqual({
    month: "2026-09",
    rule: "r1",
    year: 2026,
  });
});

test("a single year's list of one is named in the singular", async () => {
  savedWith({
    applied: 1,
    years: [
      { year: 2026, applied: 1, adopted: 0, listed: 1 },
      { year: 2025, applied: 0, adopted: 0, listed: 0 },
    ],
  });
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: "Save rule" }));
  expect(
    await screen.findByText("Rule saved · applied to 1 other entry in 2026"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "View" })).toBeInTheDocument();
});

test("entries sorted only in accounts hidden from Expenses: no count and no View", async () => {
  savedWith({ applied: 2, years: [] });
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: "Save rule" }));
  expect(await screen.findByText("Rule saved")).toBeInTheDocument();
  expect(screen.queryByText(/applied to/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "View" }),
  ).not.toBeInTheDocument();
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
    screen.queryByRole("button", { name: "Offer another category" });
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
  expect(pattern).toHaveProperty(
    "selectionStart",
    "corner grocer braga".length,
  );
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
      return HttpResponse.json({
        rule: savedRule,
        applied: 0,
        adopted: 0,
        applied_ids: [],
        years: [],
      });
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

const MONTHS_ERROR =
  "Months earlier must be a whole number: enter one from 1 to 12.";
const DAY_ERROR = "That isn’t a day this rule can use: enter one from 2 to 31.";
const AMOUNT_ERROR =
  "That isn’t an amount: enter it like 9.99, without a sign.";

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
  ["earlier", "Months earlier", "13", MONTHS_ERROR],
  ["earlier", "Months earlier", "1.5", MONTHS_ERROR],
  ["earlier", "Months earlier", "", MONTHS_ERROR],
  ["next", "From day", "1", DAY_ERROR],
  ["next", "From day", "32", DAY_ERROR],
])(
  "%s with %j is refused once the field is left, and Save stops with it in view",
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
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("aria-invalid", "true");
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
  ["earlier", "Months earlier", MONTHS_ERROR],
  ["next", "From day", DAY_ERROR],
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
  await user.tab();
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save rule" })).toBeEnabled();
});

test("a shift error shown before the action flipped away waits for a blur again when it comes back", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
  );
  const user = userEvent.setup();
  renderShift();
  await user.selectOptions(
    await screen.findByLabelText("Counts in"),
    "earlier",
  );
  const months = screen.getByLabelText("Months earlier");
  await user.clear(months);
  await user.type(months, "0");
  await user.tab();
  expect(await screen.findByText(MONTHS_ERROR)).toBeInTheDocument();

  const outcome = screen.getByLabelText("Category");
  const category = (outcome as HTMLSelectElement).value;
  await user.selectOptions(outcome, "exclude");
  await user.selectOptions(outcome, category);

  // Back with the same "0": no error until the person leaves the field (or saves).
  const again = screen.getByLabelText("Months earlier");
  expect(again).toHaveValue(0);
  expect(screen.queryByText(MONTHS_ERROR)).not.toBeInTheDocument();
  expect(again).toHaveAttribute("aria-invalid", "false");
  again.focus();
  await user.tab();
  expect(await screen.findByText(MONTHS_ERROR)).toBeInTheDocument();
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
  await user.tab();
  expect(
    await screen.findByText(
      "Months earlier must be a whole number: enter one from 1 to 12.",
    ),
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

test("the preview asks again with the apply switch, which decides what would move", async () => {
  const previews: { apply?: unknown }[] = [];
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      previews.push((await request.json()) as never);
      return HttpResponse.json(preview);
    }),
  );
  const user = userEvent.setup();
  renderShift();
  await waitFor(() => expect(previews.at(-1)?.apply).toBe(true));
  await user.click(
    screen.getByLabelText("Also apply to matching entries still to categorise"),
  );
  await waitFor(() => expect(previews.at(-1)?.apply).toBe(false));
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

// --- Letting a rule take entries categorised by hand ---
const adoptRow = (i: number) => ({
  id: `a${i}`,
  effective_date: "2026-08-31",
  description: `RENT PAYMENT ${i}`,
  amount: "-650.0000",
  currency: "EUR",
  classification: "categorised",
  category_id: "c-food",
});
const adoptPreview = (total: number, shown = Math.min(total, 50)) => ({
  ...preview,
  moves_month: total,
  adoptable: Array.from({ length: shown }, (_, i) => adoptRow(i + 1)),
  adoptable_total: total,
  adoptable_ids: Array.from({ length: total }, (_, i) => `a${i + 1}`),
});

type Captured = { previews: Record<string, unknown>[]; saved: unknown[] };
function adoptServer(prev: object, applied = 0) {
  const cap: Captured = { previews: [], saved: [] };
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      cap.previews.push((await request.json()) as never);
      return HttpResponse.json(prev);
    }),
    http.post("/api/v1/rules", async ({ request }) => {
      cap.saved.push(await request.json());
      return HttpResponse.json(
        {
          rule: savedRule,
          applied,
          adopted: 2,
          applied_ids: ["a1", "a2"],
          years: [{ year: 2026, applied, adopted: 2, listed: applied + 2 }],
        },
        { status: 201 },
      );
    }),
  );
  return cap;
}
async function openShifted(
  shift: "own" | "earlier" | "next" = "earlier",
  onClose: () => void = () => {},
) {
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
  if (shift !== "own")
    await user.selectOptions(await screen.findByLabelText("Counts in"), shift);
  return user;
}

describe("letting the rule take entries categorised by hand", () => {
  test("the preview request carries the action, categories and shift", async () => {
    const cap = adoptServer(adoptPreview(0));
    await openShifted("earlier");
    await waitFor(() =>
      expect(cap.previews.at(-1)).toMatchObject({
        action: "categorise",
        category_ids: ["c-food"],
        month_shift: { months_earlier: 1, next_month_from_day: null },
      }),
    );
  });

  test("the preview names them only when a shift is active", async () => {
    adoptServer(adoptPreview(3));
    const user = await openShifted("own");
    await screen.findByText(/Matches 23 entries/);
    expect(screen.queryByText(/categorised by hand/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Counts in"), "earlier");
    expect(
      await screen.findByText(
        "3 entries you categorised by hand also match · you’ll choose whether the rule takes them",
      ),
    ).toBeInTheDocument();
  });

  test("the preview line is absent when none are adoptable", async () => {
    adoptServer(adoptPreview(0));
    await openShifted("earlier");
    await screen.findByText(/Matches 23 entries/);
    expect(screen.queryByText(/categorised by hand/)).not.toBeInTheDocument();
  });

  test("Save rule with some adoptable moves to a second step and sends nothing", async () => {
    const cap = adoptServer(adoptPreview(2));
    const user = await openShifted("earlier");
    await screen.findByText(/also match/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByRole("heading", {
        name: "Let the rule take these entries?",
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        /2 entries you categorised by hand match this rule\. If the rule takes them, they count 1 month earlier\./,
      ),
    ).toBeInTheDocument();
    const list = within(dialog).getByRole("list", {
      name: "Entries the rule would take",
    });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(dialog).queryByText(/and \d+ more/)).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Let the rule take them" }),
    ).toHaveFocus();
    expect(cap.saved).toHaveLength(0);
  });

  test("singular copy for one entry", async () => {
    adoptServer(adoptPreview(1));
    const user = await openShifted("next");
    await screen.findByText(/also matches/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    expect(
      await screen.findByRole("heading", {
        name: "Let the rule take this entry?",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/in the next month, when booked from day 28 on/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Keep it as it is" }),
    ).toBeInTheDocument();
  });

  test("with more than 50 it says how many more, under the list", async () => {
    adoptServer(adoptPreview(62));
    const user = await openShifted("earlier");
    await screen.findByText(/also match/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    const list = await screen.findByRole("list", {
      name: "Entries the rule would take",
    });
    expect(within(list).getAllByRole("listitem")).toHaveLength(50);
    expect(screen.getByText("and 12 more entries")).toBeInTheDocument();
    expect(list).not.toContainElement(screen.getByText("and 12 more entries"));
    expect(
      screen.getByText(/62 entries you categorised by hand/),
    ).toBeVisible();
  });

  test("Let the rule take them sends every adoptable id, not only the shown ones", async () => {
    const cap = adoptServer(adoptPreview(62));
    const onClose = vi.fn();
    const user = await openShifted("earlier", onClose);
    await screen.findByText(/also match/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await user.click(
      await screen.findByRole("button", { name: "Let the rule take them" }),
    );
    await waitFor(() => expect(cap.saved).toHaveLength(1));
    const body = cap.saved[0] as { adopt_ids: string[] };
    expect(body.adopt_ids).toHaveLength(62);
    expect(body.adopt_ids[61]).toBe("a62");
    expect(
      await screen.findByText(
        "Rule saved · took over 2 entries you categorised by hand in 2026",
      ),
    ).toBeInTheDocument();
    expect(onClose).toHaveBeenCalled();
  });

  test("the toast joins what the rule applied and what it took over", async () => {
    adoptServer(adoptPreview(2), 4);
    const user = await openShifted("earlier");
    await screen.findByText(/also match/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await user.click(
      await screen.findByRole("button", { name: "Let the rule take them" }),
    );
    expect(
      await screen.findByText(
        "Rule saved · applied to 4 other entries · took over 2 entries you categorised by hand · all in 2026",
      ),
    ).toBeInTheDocument();
  });

  test("Keep them as they are saves with no adoption", async () => {
    const cap = adoptServer(adoptPreview(2));
    const onClose = vi.fn();
    const user = await openShifted("earlier", onClose);
    await screen.findByText(/also match/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await user.click(
      await screen.findByRole("button", { name: "Keep them as they are" }),
    );
    await waitFor(() => expect(cap.saved).toHaveLength(1));
    expect(cap.saved[0]).toMatchObject({ adopt_ids: [] });
    expect(onClose).toHaveBeenCalled();
  });

  test("Back returns to the form intact with focus on Save rule", async () => {
    const cap = adoptServer(adoptPreview(2));
    const user = await openShifted("earlier");
    const pattern = await screen.findByLabelText(
      "Matches when the description contains",
    );
    await user.type(pattern, " x");
    await screen.findByText(/also match/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(
      screen.getByLabelText("Matches when the description contains"),
    ).toHaveValue("corner grocer braga x");
    expect(screen.getByLabelText("Counts in")).toHaveValue("earlier");
    expect(screen.getByRole("button", { name: "Save rule" })).toHaveFocus();
    expect(cap.saved).toHaveLength(0);
  });

  test("Escape closes without saving", async () => {
    const cap = adoptServer(adoptPreview(2));
    const onClose = vi.fn();
    const user = await openShifted("earlier", onClose);
    await screen.findByText(/also match/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await screen.findByRole("button", { name: "Back" });
    // jsdom does not turn Escape into the dialog's `cancel` event; the browser does.
    fireEvent(screen.getByRole("dialog"), new Event("cancel"));
    expect(onClose).toHaveBeenCalled();
    expect(cap.saved).toHaveLength(0);
  });

  test("no second step without a shift, even with adoptable entries", async () => {
    const cap = adoptServer(adoptPreview(2));
    const user = await openShifted("own");
    await screen.findByText(/Matches 23 entries/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(cap.saved).toHaveLength(1));
    expect(cap.saved[0]).not.toHaveProperty("adopt_ids");
    expect(
      screen.queryByRole("button", { name: "Back" }),
    ).not.toBeInTheDocument();
  });

  test("no second step when nothing is adoptable", async () => {
    const cap = adoptServer(adoptPreview(0));
    const user = await openShifted("earlier");
    await screen.findByText(/Matches 23 entries/);
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(cap.saved).toHaveLength(1));
    expect(cap.saved[0]).not.toHaveProperty("adopt_ids");
  });

  test("a save pressed while the preview is stale waits for it", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const cap: { saved: unknown[] } = { saved: [] };
    let calls = 0;
    server.use(
      http.post("/api/v1/rules/preview", async () => {
        calls += 1;
        if (calls > 1) await gate;
        return HttpResponse.json(calls > 1 ? adoptPreview(2) : adoptPreview(0));
      }),
      http.post("/api/v1/rules", async ({ request }) => {
        cap.saved.push(await request.json());
        return HttpResponse.json(
          {
            rule: savedRule,
            applied: 0,
            adopted: 0,
            applied_ids: [],
            years: [],
          },
          { status: 201 },
        );
      }),
    );
    const user = await openShifted("own");
    await screen.findByText(/Matches 23 entries/);
    await user.selectOptions(screen.getByLabelText("Counts in"), "earlier");
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    expect(cap.saved).toHaveLength(0);
    release();
    expect(
      await screen.findByRole("button", { name: "Let the rule take them" }),
    ).toBeInTheDocument();
    expect(cap.saved).toHaveLength(0);
  });

  test("a failed preview saves without offering anything", async () => {
    const cap: { saved: unknown[] } = { saved: [] };
    server.use(
      http.post("/api/v1/rules/preview", () =>
        HttpResponse.json({ title: "boom", status: 500 }, { status: 500 }),
      ),
      http.post("/api/v1/rules", async ({ request }) => {
        cap.saved.push(await request.json());
        return HttpResponse.json(
          {
            rule: savedRule,
            applied: 0,
            adopted: 0,
            applied_ids: [],
            years: [],
          },
          { status: 201 },
        );
      }),
    );
    const user = await openShifted("earlier");
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(cap.saved).toHaveLength(1));
  });
});

describe("rule dialog layout", () => {
  test("only the number control is narrow; its wrapper is as wide as the selects", async () => {
    adoptServer(adoptPreview(0));
    await openShifted("earlier");
    const input = await screen.findByLabelText("Months earlier");
    expect(input).toHaveClass("w-32");
    expect(input).not.toHaveClass("w-full");
    expect(input.closest("div.max-w-xs")).toHaveClass("w-full");
  });

  test("the selects share one width and the next-month option is short", async () => {
    adoptServer(adoptPreview(0));
    await openShifted("own");
    for (const label of ["Category", "Counts in"])
      expect(screen.getByLabelText(label).closest("div.max-w-sm")).toHaveClass(
        "w-full",
      );
    expect(
      screen.getByRole("option", { name: "The next month, from a day on" }),
    ).toBeInTheDocument();
  });
});

describe("a save waiting for the preview", () => {
  // The first preview answers at once; later ones wait for `release`.
  function gatedServer() {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const cap: { saved: unknown[] } = { saved: [] };
    let calls = 0;
    server.use(
      http.post("/api/v1/rules/preview", async () => {
        calls += 1;
        if (calls > 1) await gate;
        return HttpResponse.json(calls > 1 ? adoptPreview(2) : adoptPreview(0));
      }),
      http.post("/api/v1/rules", async ({ request }) => {
        cap.saved.push(await request.json());
        return HttpResponse.json(
          {
            rule: savedRule,
            applied: 0,
            adopted: 0,
            applied_ids: [],
            years: [],
          },
          { status: 201 },
        );
      }),
    );
    return { cap, release };
  }

  test("closing the dialog drops it: nothing is saved or offered once the preview settles", async () => {
    const { cap, release } = gatedServer();
    const onClose = vi.fn();
    const user = await openShifted("own", onClose);
    await screen.findByText(/Matches 23 entries/);
    await user.selectOptions(screen.getByLabelText("Counts in"), "earlier");
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    fireEvent(screen.getByRole("dialog"), new Event("cancel"));
    expect(onClose).toHaveBeenCalled();
    release();
    await new Promise((r) => setTimeout(r, 100));
    expect(cap.saved).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Let the rule take them" }),
    ).not.toBeInTheDocument();
  });

  test("an edit drops it: the person presses Save again for the new values", async () => {
    const { cap, release } = gatedServer();
    const user = await openShifted("own");
    await screen.findByText(/Matches 23 entries/);
    await user.selectOptions(screen.getByLabelText("Counts in"), "earlier");
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await user.type(
      screen.getByLabelText("Matches when the description contains"),
      "x",
    );
    release();
    await new Promise((r) => setTimeout(r, 500));
    expect(cap.saved).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Let the rule take them" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save rule" })).toBeEnabled();
  });
});

test("while a save is in flight the dialog cannot be closed, and it closes once after", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  server.use(
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    http.post("/api/v1/rules", async () => {
      await gate;
      return HttpResponse.json(
        { rule: savedRule, applied: 0, adopted: 0, applied_ids: [], years: [] },
        { status: 201 },
      );
    }),
  );
  const onClose = vi.fn();
  const user = await openShifted("own", onClose);
  await screen.findByText(/Matches 23 entries/);
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  const dialog = screen.getByRole("dialog");
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Close" }),
    ).toBeDisabled(),
  );
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  await user.click(dialog);
  expect(onClose).not.toHaveBeenCalled();
  release();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  fireEvent(dialog, new Event("close"));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("step 2 keeps its entries when the preview later fails", async () => {
  let fail = false;
  server.use(
    http.post("/api/v1/rules/preview", () =>
      fail
        ? HttpResponse.json({ title: "boom", status: 500 }, { status: 500 })
        : HttpResponse.json(adoptPreview(2)),
    ),
  );
  const user = await openShifted("earlier");
  await screen.findByText(/also match/);
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await screen.findByRole("button", { name: "Let the rule take them" });
  fail = true;
  fireEvent.focus(window);
  document.dispatchEvent(new Event("visibilitychange"));
  await new Promise((r) => setTimeout(r, 200));
  expect(
    screen.getByRole("heading", { name: "Let the rule take these entries?" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Let the rule take them" }),
  ).toBeInTheDocument();
});

const namedRule = {
  id: "r1",
  pattern: "streamly",
  action: "categorise" as const,
  category_ids: ["c-food"],
  is_recurring: false,
  enabled: true,
  paused: false,
  matched_this_year: 1,
  matched_year: 2026,
  last_match: "2026-09-27",
  created_at: "2026-09-30T00:00:00Z",
  month_shift: { months_earlier: 0, next_month_from_day: null },
  schedule: { frequency: "monthly", due_month: null },
  label: "Films subscription",
  amount: { value: "-9.9900", currency: "EUR" },
};
const streamly = txn({
  id: "t9",
  counterparty_name: "Streamly",
  remittance_information: null,
  description: "Streamly",
  amount: "-9.9900",
  currency: "EUR",
});
const streamlyMode = {
  kind: "create",
  row: streamly,
  outcome: { kind: "category", category_id: "c-food" },
} as const;

function captureRules() {
  const cap: {
    previews: { amount?: unknown }[];
    created?: Record<string, unknown>;
    patched?: Record<string, unknown>;
  } = { previews: [] };
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      cap.previews.push((await request.json()) as { amount?: unknown });
      return HttpResponse.json(preview);
    }),
    http.post("/api/v1/rules", async ({ request }) => {
      cap.created = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(
        { rule: namedRule, applied: 0, adopted: 0, applied_ids: [], years: [] },
        { status: 201 },
      );
    }),
    http.patch("/api/v1/rules/r1", async ({ request }) => {
      cap.patched = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        rule: { ...namedRule, label: null, amount: null },
        applied: 0,
        adopted: 0,
        applied_ids: [],
        years: [],
      });
    }),
  );
  return cap;
}

function renderDialog(mode: Parameters<typeof RememberDialog>[0]["mode"]) {
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog open onClose={() => {}} month="2026-09" mode={mode} />
    </TestProviders>,
  );
  return user;
}

test("a name and an exact amount go with the rule, and the preview counts only that amount", async () => {
  const cap = captureRules();
  const user = renderDialog(streamlyMode);
  await user.type(
    await screen.findByLabelText("Name (optional)"),
    "Films subscription",
  );
  await user.click(
    screen.getByRole("button", { name: /Use this entry’s amount \(.*9\.99\)/ }),
  );
  expect(screen.getByLabelText("Amount")).toHaveValue("out");
  const exact = screen.getByLabelText("Exact amount (EUR)");
  expect(exact).toHaveValue("9.99");
  expect(exact).toHaveFocus();
  await waitFor(() =>
    expect(cap.previews.at(-1)?.amount).toEqual({
      value: "-9.99",
      currency: "EUR",
    }),
  );
  // Clicking again changes nothing, and the button stays where it was.
  await user.click(
    screen.getByRole("button", { name: /Use this entry’s amount/ }),
  );
  expect(screen.getByLabelText("Exact amount (EUR)")).toHaveValue("9.99");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(cap.created).toMatchObject({
      label: "Films subscription",
      amount: { value: "-9.99", currency: "EUR" },
    }),
  );
});

test("only the final amount is previewed after quick typing", async () => {
  const cap = captureRules();
  const user = renderDialog(streamlyMode);
  await user.click(
    await screen.findByRole("button", { name: /Use this entry’s amount/ }),
  );
  await waitFor(() =>
    expect(cap.previews.at(-1)?.amount).toEqual({
      value: "-9.99",
      currency: "EUR",
    }),
  );
  cap.previews.length = 0;
  const exact = screen.getByLabelText("Exact amount (EUR)");
  await user.clear(exact);
  await user.type(exact, "12.50");
  await waitFor(() =>
    expect(cap.previews.at(-1)?.amount).toEqual({
      value: "-12.50",
      currency: "EUR",
    }),
  );
  expect(cap.previews.map((p) => p.amount)).toEqual([
    { value: "-12.50", currency: "EUR" },
  ]);
});

test("any amount is the default: no exact field, and the rule goes without one", async () => {
  const cap = captureRules();
  const user = renderDialog(streamlyMode);
  const mode = await screen.findByLabelText("Amount");
  expect(mode).toHaveValue("any");
  expect(screen.queryByLabelText(/Exact amount/)).not.toBeInTheDocument();
  expect(
    screen.getByText(/Choose an exact amount to tell apart entries/),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(cap.created).toMatchObject({ label: null, amount: null }),
  );
  expect(cap.previews.at(-1)?.amount).toBeNull();
});

test("money in is sent positive, and choosing an exact mode focuses the amount", async () => {
  const cap = captureRules();
  const user = renderDialog(streamlyMode);
  await user.selectOptions(await screen.findByLabelText("Amount"), "in");
  const exact = screen.getByLabelText("Exact amount (EUR)");
  expect(exact).toHaveFocus();
  expect(
    screen.queryByText(/Choose an exact amount to tell apart entries/),
  ).not.toBeInTheDocument();
  await user.type(exact, "50");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(cap.created).toMatchObject({
      amount: { value: "50.00", currency: "EUR" },
    }),
  );
});

test("the amount's currency is the entry's", async () => {
  captureRules();
  const user = renderDialog({
    ...streamlyMode,
    row: { ...streamly, amount: "-12.0000", currency: "USD" },
  });
  await user.selectOptions(await screen.findByLabelText("Amount"), "out");
  expect(screen.getByLabelText("Exact amount (USD)")).toBeInTheDocument();
});

test("an amount that isn't one, or carries a sign, says why once it is left and stops the save", async () => {
  const cap = captureRules();
  const user = renderDialog(streamlyMode);
  await user.selectOptions(await screen.findByLabelText("Amount"), "out");
  const exact = screen.getByLabelText("Exact amount (EUR)");
  const save = screen.getByRole("button", { name: "Save rule" });
  // Mid-typing: "27." is on the way to "27.50", so nothing is said and Save stays enabled.
  await user.type(exact, "27.");
  expect(screen.queryByText(AMOUNT_ERROR)).not.toBeInTheDocument();
  expect(exact).not.toHaveAttribute("aria-invalid", "true");
  expect(save).toBeEnabled();
  await user.tab();
  expect(screen.getByText(AMOUNT_ERROR)).toBeInTheDocument();
  expect(exact).toHaveAttribute("aria-invalid", "true");
  expect(save).toBeEnabled();
  // The keystroke that makes it valid clears the error at once.
  await user.click(exact);
  await user.type(exact, "5");
  expect(screen.queryByText(AMOUNT_ERROR)).not.toBeInTheDocument();
  // An invalid partial after that stays quiet until the next blur.
  await user.clear(exact);
  await user.type(exact, "27.");
  expect(screen.queryByText(AMOUNT_ERROR)).not.toBeInTheDocument();
  for (const bad of ["9.999", "-9.99", "−9.99"]) {
    await user.clear(exact);
    await user.type(exact, bad);
    await user.tab();
    expect(screen.getByText(AMOUNT_ERROR)).toBeInTheDocument();
    await user.click(exact);
  }
  expect(cap.created).toBeUndefined();
});

test("Save with an invalid amount that was never left shows the error, focuses it and sends nothing", async () => {
  const cap = captureRules();
  const user = renderDialog(streamlyMode);
  await user.selectOptions(await screen.findByLabelText("Amount"), "out");
  const exact = screen.getByLabelText("Exact amount (EUR)");
  await user.type(exact, "27.");
  // Enter in the pattern field saves without any blur on the amount.
  await user.type(screen.getByLabelText(/^Matches when/), "{Enter}");
  expect(screen.getByText(AMOUNT_ERROR)).toBeInTheDocument();
  expect(exact).toHaveFocus();
  expect(cap.created).toBeUndefined();
});

test("the amount error is not shown for an empty field that was left", async () => {
  const user = renderDialog(streamlyMode);
  await user.selectOptions(await screen.findByLabelText("Amount"), "out");
  await user.click(screen.getByLabelText("Exact amount (EUR)"));
  await user.tab();
  expect(screen.queryByText(AMOUNT_ERROR)).not.toBeInTheDocument();
  expect(screen.queryByText(/Enter the amount/)).not.toBeInTheDocument();
});

test.each([
  ["earlier", "Months earlier", MONTHS_ERROR, "12"],
  ["next", "From day", DAY_ERROR, "25"],
])(
  "%s: clearing the field and typing shows no error on the way, and the error clears when valid",
  async (choice, label, message, good) => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    );
    renderShift();
    await user.selectOptions(await screen.findByLabelText("Counts in"), choice);
    const field = screen.getByLabelText(label);
    await user.clear(field);
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save rule" })).toBeEnabled();
    await user.type(field, "0");
    await user.tab();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    await user.click(field);
    await user.clear(field);
    // Still wrong, so the error stays instead of flickering.
    expect(screen.getByText(message)).toBeInTheDocument();
    await user.type(field, good);
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(field).not.toHaveAttribute("aria-invalid", "true");
  },
);

test("'Use this entry's amount' and 'Offer another category' are secondary buttons", async () => {
  renderDialog(streamlyMode);
  for (const name of [/Use this entry’s amount/, "Offer another category"]) {
    const b = await screen.findByRole("button", { name });
    expect(b.className).toContain("border-border-strong");
  }
});

test("an exact mode with no amount says so on Save, sends nothing and focuses the amount", async () => {
  const cap = captureRules();
  const user = renderDialog(streamlyMode);
  await user.selectOptions(await screen.findByLabelText("Amount"), "out");
  const save = screen.getByRole("button", { name: "Save rule" });
  expect(save).toBeEnabled();
  await user.click(save);
  expect(
    screen.getByText("Enter the amount, or choose Any amount."),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Exact amount (EUR)")).toHaveFocus();
  await new Promise((r) => setTimeout(r, 50));
  expect(cap.created).toBeUndefined();
  await user.type(screen.getByLabelText("Exact amount (EUR)"), "9");
  expect(
    screen.queryByText("Enter the amount, or choose Any amount."),
  ).not.toBeInTheDocument();
});

test("editing a rule can drop its name and its amount", async () => {
  const cap = captureRules();
  const user = renderDialog({ kind: "edit", rule: namedRule as Rule });
  const name = await screen.findByLabelText("Name (optional)");
  expect(name).toHaveValue("Films subscription");
  expect(screen.getByLabelText("Amount")).toHaveValue("out");
  expect(screen.getByLabelText("Exact amount (EUR)")).toHaveValue("9.99");
  expect(
    screen.queryByRole("button", { name: /Use this entry’s amount/ }),
  ).not.toBeInTheDocument();
  await user.clear(name);
  await user.selectOptions(screen.getByLabelText("Amount"), "any");
  expect(screen.queryByLabelText(/Exact amount/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(cap.patched).toMatchObject({ label: null, amount: null }),
  );
});

test("editing a rule without an amount takes the household's currency", async () => {
  const cap = captureRules();
  const user = renderDialog({
    kind: "edit",
    rule: { ...namedRule, label: null, amount: null } as Rule,
  });
  // The exact options wait for the household's currency.
  await waitFor(() =>
    expect(
      screen.getByRole("option", { name: "Exactly, money in" }),
    ).toBeEnabled(),
  );
  await user.selectOptions(screen.getByLabelText("Amount"), "in");
  await user.type(await screen.findByLabelText("Exact amount (EUR)"), "12,5");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(cap.patched).toMatchObject({
      amount: { value: "12.50", currency: "EUR" },
    }),
  );
});

test("an overlapping rule is named by its name, or by its text and amount", async () => {
  server.use(
    http.post("/api/v1/rules/preview", () =>
      HttpResponse.json({
        ...preview,
        overlaps: [
          {
            id: "r7",
            pattern: "streamly",
            label: null,
            amount: { value: "-9.9900", currency: "EUR" },
          },
          {
            id: "r8",
            pattern: "streamly",
            label: "Music plan",
            amount: { value: "-4.9900", currency: "EUR" },
          },
        ],
      }),
    ),
  );
  renderDialog(streamlyMode);
  expect(
    await screen.findByText(/Overlaps the rule “streamly” at .*9\.99/),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Overlaps the rule “Music plan”"),
  ).toBeInTheDocument();
});

describe("a recurring bill's schedule", () => {
  const MONTHLY = { frequency: "monthly", due_month: null };
  function captureCreate() {
    const box: { body?: Record<string, unknown> } = {};
    server.use(
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
      http.post("/api/v1/rules", async ({ request }) => {
        box.body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            rule: savedRule,
            applied: 0,
            adopted: 0,
            applied_ids: [],
            years: [],
          },
          { status: 201 },
        );
      }),
    );
    return box;
  }
  const open = (mode: Parameters<typeof renderDialog>[0]) => {
    const user = renderDialog(mode);
    return user;
  };

  test("a bill category and Recurring on show How often; every year in March is sent", async () => {
    const box = captureCreate();
    const user = open(createMode());
    await screen.findByRole("button", { name: "Save rule" });
    expect(screen.queryByText("How often")).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Recurring bill" }));
    expect(screen.getByText("How often")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Every year" }));
    await user.click(screen.getByRole("radio", { name: "March" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(box.body?.schedule).toEqual({
        frequency: "yearly",
        due_month: 3,
      }),
    );
  });

  test("a non-monthly draft with no month asks for one and sends nothing", async () => {
    const box = captureCreate();
    const user = open(createMode());
    await user.click(
      await screen.findByRole("switch", { name: "Recurring bill" }),
    );
    await user.click(screen.getByRole("radio", { name: "Every 3 months" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    expect(await screen.findByText("Pick the month it's due.")).toBeVisible();
    expect(box.body).toBeUndefined();
    await user.click(screen.getByRole("radio", { name: "February" }));
    expect(screen.queryByText("Pick the month it's due.")).toBeNull();
  });

  test("custom with no month ticked asks for one and focuses the first month", async () => {
    const box = captureCreate();
    const user = open(createMode());
    await user.click(
      await screen.findByRole("switch", { name: "Recurring bill" }),
    );
    await user.click(screen.getByRole("radio", { name: "Custom" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    expect(await screen.findByText("Pick at least one month.")).toBeVisible();
    expect(screen.getByRole("button", { name: "January" })).toHaveFocus();
    expect(box.body).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "April" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(box.body?.schedule).toEqual({
        frequency: "custom",
        due_month: null,
        months: [4],
      }),
    );
  });

  test("an income category, or Recurring off, shows no schedule and sends monthly", async () => {
    const box = captureCreate();
    const user = open(createMode("c-salary"));
    await user.click(
      await screen.findByRole("switch", { name: "Recurring bill" }),
    );
    expect(screen.queryByText("How often")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(box.body?.schedule).toEqual(MONTHLY));
  });

  test("the choice is kept but sent as monthly while Recurring is off", async () => {
    const box = captureCreate();
    const user = open(createMode());
    const sw = await screen.findByRole("switch", { name: "Recurring bill" });
    await user.click(sw);
    await user.click(screen.getByRole("radio", { name: "Every year" }));
    await user.click(screen.getByRole("radio", { name: "March" }));
    await user.click(sw);
    expect(screen.queryByText("How often")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(box.body?.schedule).toEqual(MONTHLY));
    await user.click(sw);
    expect(screen.getByRole("radio", { name: "March" })).toBeChecked();
  });

  test("Offer another category is hidden while a non-monthly schedule is chosen", async () => {
    const user = open(createMode());
    await user.click(
      await screen.findByRole("switch", { name: "Recurring bill" }),
    );
    expect(
      screen.getByRole("button", { name: "Offer another category" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Every year" }));
    expect(
      screen.queryByRole("button", { name: "Offer another category" }),
    ).not.toBeInTheDocument();
  });

  test("editing starts from the rule's schedule", async () => {
    let patched: Record<string, unknown> | undefined;
    server.use(
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
      http.patch("/api/v1/rules/r1", async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          rule: savedRule,
          applied: 0,
          adopted: 0,
          applied_ids: [],
          years: [],
        });
      }),
    );
    const user = open({
      kind: "edit",
      rule: {
        ...savedRule,
        is_recurring: true,
        schedule: { frequency: "quarterly", due_month: 2 },
      },
    });
    expect(await screen.findByText("How often")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Every 3 months" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "February" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(patched?.schedule).toEqual({
        frequency: "quarterly",
        due_month: 2,
      }),
    );
  });
});

describe("linking a recurring bill to its payment", () => {
  const payment = billPayment();
  const linkMode = (row: Txn = payment) => ({
    kind: "link" as const,
    bill: BILL,
    row,
  });
  function captureLink(
    answer: () => Response = () => HttpResponse.json(linkOut()),
  ) {
    const box: { body?: Record<string, unknown>; path?: string } = {};
    server.use(
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
      http.post("/api/v1/rules/bills/:id/link", async ({ request, params }) => {
        box.body = (await request.json()) as Record<string, unknown>;
        box.path = String(params.id);
        return answer();
      }),
    );
    return box;
  }

  test("link mode is titled for the bill, prefilled, and shows only what a link uses", async () => {
    captureLink();
    renderDialog(linkMode());
    const dialog = await screen.findByRole("dialog", {
      name: "Create rule for Car insurance",
    });
    expect(
      within(dialog).getByText(
        "Payments that match count as Car insurance from now on.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByLabelText("Matches when the description contains"),
    ).toHaveValue("insurer example sa");
    expect(within(dialog).getByLabelText("Name (optional)")).toHaveValue(
      "Car insurance",
    );
    // A link matches text only, is always recurring, and has exactly one category.
    expect(within(dialog).queryByLabelText("Amount")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /use this entry/i }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("switch", { name: "Recurring bill" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Offer another category" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("radio", { name: "Every year" }),
    ).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "March" })).toBeChecked();
    // Expense categories only: no income, Transfer or Exclude.
    await within(dialog).findByRole("option", { name: "🍽️ Food" });
    const options = within(
      within(dialog).getByLabelText("Category"),
    ).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Choose a category",
      "🍽️ Food",
      "🏠 Rent",
      "❤️‍🩹 Health",
      "🩺 Child health",
    ]);
  });

  test("an uncategorised payment asks for the category on Save, then links it", async () => {
    const box = captureLink();
    const user = renderDialog(linkMode());
    await user.click(await screen.findByRole("button", { name: "Save rule" }));
    const category = screen.getByLabelText("Category");
    expect(
      await screen.findByText("Choose the bill's category."),
    ).toBeVisible();
    expect(category).toHaveFocus();
    expect(box.body).toBeUndefined();
    await user.selectOptions(category, "c-health");
    expect(screen.queryByText("Choose the bill's category.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(box.body).toEqual({
        transaction_id: "t-ins",
        rule_id: null,
        pattern: "insurer example sa",
        category_ids: ["c-health"],
        label: "Car insurance",
        schedule: { frequency: "yearly", due_month: 3 },
        month_shift: { months_earlier: 0, next_month_from_day: null },
        apply: true,
      }),
    );
    expect(box.path).toBe("b-car");
    expect(
      await screen.findByText("Linked to Car insurance"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  test("a payment already in an expense category starts with it", async () => {
    const box = captureLink();
    const user = renderDialog(
      linkMode(
        billPayment({ classification: "categorised", category_id: "c-rent" }),
      ),
    );
    const category = await screen.findByLabelText("Category");
    await waitFor(() => expect(category).toHaveValue("c-rent"));
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(box.body?.category_ids).toEqual(["c-rent"]));
  });

  test("a pattern the payment doesn't contain is named when left, and stops the save", async () => {
    const box = captureLink();
    const user = renderDialog(
      linkMode(
        billPayment({ classification: "categorised", category_id: "c-health" }),
      ),
    );
    const pattern = await screen.findByLabelText(
      "Matches when the description contains",
    );
    await user.clear(pattern);
    await user.type(pattern, "insurer other");
    expect(screen.queryByText(/doesn't contain these words/)).toBeNull();
    await user.tab();
    const message =
      "This payment doesn't contain these words. Keep words from “insurer example sa”.";
    expect(await screen.findByText(message)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    expect(pattern).toHaveFocus();
    expect(box.body).toBeUndefined();
    await user.clear(pattern);
    await user.type(pattern, "insurer example");
    expect(screen.queryByText(message)).toBeNull();
  });

  test("the server's refusal of the pattern shows on the field, not in an alert", async () => {
    captureLink(() =>
      problem(422, "unprocessable", "The pattern doesn't match this payment"),
    );
    const user = renderDialog(
      linkMode(
        billPayment({ classification: "categorised", category_id: "c-health" }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Save rule" }));
    expect(
      await screen.findByText(
        "This payment doesn't contain these words. Keep words from “insurer example sa”.",
      ),
    ).toBeVisible();
    // The field's own error is the only alert: nothing in the dialog's error box.
    expect(screen.getByRole("alert")).toHaveTextContent(
      /doesn't contain these words/,
    );
    expect(
      screen.getByLabelText("Matches when the description contains"),
    ).toHaveFocus();
  });

  test("a bill already linked shows the server's message in the dialog's alert", async () => {
    captureLink(() =>
      problem(409, "conflict", "Already the recurring bill Car insurance"),
    );
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <TestProviders>
        <RememberDialog
          open
          onClose={onClose}
          month="2026-03"
          mode={linkMode(
            billPayment({
              classification: "categorised",
              category_id: "c-health",
            }),
          )}
        />
      </TestProviders>,
    );
    await user.click(await screen.findByRole("button", { name: "Save rule" }));
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Already the recurring bill Car insurance",
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a link with no snapshot to undo says so with no Undo", async () => {
    captureLink(() => HttpResponse.json(linkOut({ undo: null })));
    const user = renderDialog(
      linkMode(
        billPayment({ classification: "categorised", category_id: "c-health" }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Save rule" }));
    expect(
      await screen.findByText("Linked to Car insurance"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("the toast counts the other entries the rule took", async () => {
    captureLink(() =>
      HttpResponse.json(linkOut({ applied_ids: ["t-ins", "t-a", "t-b"] })),
    );
    const user = renderDialog(
      linkMode(
        billPayment({ classification: "categorised", category_id: "c-health" }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Save rule" }));
    expect(
      await screen.findByText(
        "Linked to Car insurance · applied to 2 other entries",
      ),
    ).toBeInTheDocument();
  });

  test("merge mode edits the rule that categorised the payment, with the bill's name and schedule", async () => {
    const box = captureLink();
    const rule: Rule = {
      ...savedRule,
      id: "r-ins",
      pattern: "insurer example",
      category_ids: ["c-health"],
      label: "Insurer",
      month_shift: { months_earlier: 1, next_month_from_day: null },
    };
    const user = renderDialog({
      kind: "merge",
      bill: BILL,
      rule,
      row: billPayment({
        classification: "categorised",
        category_id: "c-health",
        triage_source: "rule",
        rule: { id: "r-ins", pattern: "insurer example", label: "Insurer" },
      }),
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Edit rule for Car insurance",
    });
    expect(
      within(dialog).getByText(
        "The rule “Insurer” already categorises this payment. Saving makes it Car insurance.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByLabelText("Matches when the description contains"),
    ).toHaveValue("insurer example");
    expect(within(dialog).getByLabelText("Name (optional)")).toHaveValue(
      "Car insurance",
    );
    expect(within(dialog).getByLabelText("Counts in")).toHaveValue("earlier");
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));
    await waitFor(() =>
      expect(box.body).toMatchObject({
        transaction_id: "t-ins",
        rule_id: "r-ins",
        pattern: "insurer example",
        category_ids: ["c-health"],
        label: "Car insurance",
        schedule: { frequency: "yearly", due_month: 3 },
        month_shift: { months_earlier: 1, next_month_from_day: null },
      }),
    );
  });
});
