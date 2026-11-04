import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { http, HttpResponse, problem, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { setHideAmounts } from "@/shared/privacy";
import type { Rule } from "@/features/expenses/api";
import { BILL, billPayment, linkOut, txn } from "@/features/expenses/fixtures";
import { LinkPaymentDialog } from "./LinkPaymentDialog";

// Invented entries, in the order the server ranks them (closest to the estimate first).
const payment = billPayment();
const garage = txn({
  id: "t-garage",
  effective_date: "2026-03-20",
  booking_date: "2026-03-20",
  amount: "-520.0000",
  description: "GARAGE EXAMPLE",
  counterparty_name: "GARAGE EXAMPLE",
  remittance_information: null,
  classification: "categorised",
  category_id: "c-food",
  counts_in_month: "2026-03",
});
const grocer = txn({
  id: "t-grocer",
  effective_date: "2026-03-02",
  booking_date: "2026-03-02",
  amount: "-61.4000",
  description: "Corner Grocer",
  counts_in_month: "2026-03",
});

const RULE: Rule = {
  id: "r-ins",
  pattern: "insurer example",
  action: "categorise",
  category_ids: ["c-health"],
  is_recurring: false,
  enabled: true,
  paused: false,
  matched_this_year: 1,
  matched_year: 2026,
  last_match: "2026-03-12",
  created_at: "2026-01-01T00:00:00Z",
  month_shift: { months_earlier: 0, next_month_from_day: null },
  label: null,
  schedule: { frequency: "monthly", due_month: null },
};

const preview = {
  pattern: "insurer example sa",
  matches: 1,
  unsorted_in_month: 1,
  samples: [],
  already_sorted: 0,
  already_sorted_samples: [],
  overlaps: [],
  moves_month: 0,
  adoptable: [],
  adoptable_ids: [],
  adoptable_total: 0,
};

function candidates(rows = [payment, garage, grocer]) {
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/rules/bills/:id/candidates", ({ request, params }) => {
      asked.push(`${String(params.id)}?${new URL(request.url).search}`);
      return HttpResponse.json(rows);
    }),
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
  );
  return asked;
}

function captureLink() {
  const box: { body?: Record<string, unknown> } = {};
  server.use(
    http.post("/api/v1/rules/bills/:id/link", async ({ request }) => {
      box.body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(linkOut());
    }),
  );
  return box;
}

/** The picker as the plan holds it: closing it unmounts it. */
function Harness({ onLinked }: { onLinked?: () => void }) {
  const [open, setOpen] = useState(true);
  return open ? (
    <LinkPaymentDialog
      open
      onClose={() => setOpen(false)}
      onLinked={onLinked}
      bill={BILL}
      month="2026-03"
    />
  ) : null;
}

function renderPicker(onLinked?: () => void) {
  const user = userEvent.setup();
  render(
    <TestProviders>
      <Harness onLinked={onLinked} />
    </TestProviders>,
  );
  return user;
}

const list = () => screen.findByRole("list", { name: "Payments in March" });

test("it lists the month's payments in the server's order, closest first", async () => {
  const asked = candidates();
  renderPicker();
  const dialog = await screen.findByRole("dialog", {
    name: "Link payment to Car insurance",
  });
  expect(
    within(dialog).getByText("Money out in March, closest to €480.00 first."),
  ).toBeInTheDocument();
  const rows = within(await list()).getAllByRole("button");
  expect(rows.map((r) => r.textContent)).toEqual([
    "12 MarINSURER EXAMPLE SATo categorise−€487.30",
    "20 MarGARAGE EXAMPLE🍽️ Food−€520.00",
    "2 MarCorner GrocerTo categorise−€61.40",
  ]);
  expect(asked).toEqual(["b-car??month=2026-03"]);
  expect(
    within(dialog).getByText(
      "Not listed? Link it from the entry's ⋯ menu in Expenses.",
    ),
  ).toBeInTheDocument();
});

test("picking a payment opens the rule dialog for linking, prefilled and recurring", async () => {
  candidates();
  const user = renderPicker();
  await user.click(
    within(await list()).getByRole("button", { name: /INSURER EXAMPLE SA/ }),
  );
  const rule = await screen.findByRole("dialog", {
    name: "Create rule for Car insurance",
  });
  expect(
    within(rule).getByLabelText("Matches when the description contains"),
  ).toHaveValue("insurer example sa");
  // A link is always a recurring bill: its schedule shows directly, the bill's.
  expect(within(rule).getByRole("radio", { name: "Every year" })).toBeChecked();
  expect(within(rule).getByRole("radio", { name: "March" })).toBeChecked();
});

test("Cancel in the rule dialog goes back to the list with the payment marked", async () => {
  candidates();
  const user = renderPicker();
  await user.click(
    within(await list()).getByRole("button", { name: /GARAGE EXAMPLE/ }),
  );
  const rule = await screen.findByRole("dialog", {
    name: "Create rule for Car insurance",
  });
  await user.click(within(rule).getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull(),
  );
  const row = within(await list()).getByRole("button", {
    name: /GARAGE EXAMPLE/,
  });
  expect(row).toHaveAttribute("aria-current", "true");
  expect(row).toHaveFocus();
});

test("saving links the payment, closes both dialogs and offers Undo, which sends the snapshot", async () => {
  candidates();
  const box = captureLink();
  let undone: unknown;
  server.use(
    http.post("/api/v1/rules/bills/unlink", async ({ request }) => {
      undone = await request.json();
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const onLinked = vi.fn();
  const user = renderPicker(onLinked);
  await user.click(
    within(await list()).getByRole("button", { name: /INSURER EXAMPLE SA/ }),
  );
  const rule = await screen.findByRole("dialog", {
    name: "Create rule for Car insurance",
  });
  await user.selectOptions(within(rule).getByLabelText("Category"), "c-health");
  await user.click(within(rule).getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(box.body).toMatchObject({
      transaction_id: "t-ins",
      rule_id: null,
      category_ids: ["c-health"],
    }),
  );
  expect(
    await screen.findByText("Linked to Car insurance"),
  ).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onLinked).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undone).toEqual(linkOut().undo));
});

test("a payment a rule categorised opens merge mode, and saving sends that rule", async () => {
  const sorted = billPayment({
    classification: "categorised",
    category_id: "c-health",
    triage_source: "rule",
    rule: { id: "r-ins", pattern: "insurer example", label: null },
  });
  candidates([sorted]);
  server.use(http.get("/api/v1/rules", () => HttpResponse.json([RULE])));
  const box = captureLink();
  const user = renderPicker();
  await user.click(
    within(await list()).getByRole("button", { name: /INSURER EXAMPLE SA/ }),
  );
  const rule = await screen.findByRole("dialog", {
    name: "Edit rule for Car insurance",
  });
  await user.click(within(rule).getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(box.body).toMatchObject({
      rule_id: "r-ins",
      pattern: "insurer example",
      category_ids: ["c-health"],
    }),
  );
});

test("a month with no money out says so and how to come back", async () => {
  candidates([]);
  renderPicker();
  expect(await screen.findByText("No money out in March yet.")).toBeVisible();
  expect(
    screen.getByText("Link the bill once its payment arrives."),
  ).toBeVisible();
});

test("a failed load says which month, and Try again asks again", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/rules/bills/:id/candidates", () => {
      calls += 1;
      return calls === 1
        ? problem(500, "internal", "The database is unavailable")
        : HttpResponse.json([payment]);
    }),
  );
  const user = renderPicker();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Couldn't load March's payments");
  await user.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(
    within(await list()).getByRole("button", { name: /INSURER EXAMPLE SA/ }),
  ).toBeInTheDocument();
});

describe("a payment a rule categorised always links into that rule", () => {
  const sorted = billPayment({
    classification: "categorised",
    category_id: "c-health",
    triage_source: "rule",
    rule: { id: "r-ins", pattern: "insurer example", label: null },
  });

  test("rules that fail to load stop the pick and say so; Try again opens merge mode", async () => {
    candidates([sorted]);
    let calls = 0;
    server.use(
      http.get("/api/v1/rules", () => {
        calls += 1;
        return calls === 1
          ? problem(500, "internal", "The database is unavailable")
          : HttpResponse.json([RULE]);
      }),
    );
    const user = renderPicker();
    await user.click(
      within(await list()).getByRole("button", { name: /INSURER EXAMPLE SA/ }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Couldn't load the rule that categorised this payment",
    );
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Edit rule for Car insurance" }),
    ).toBeNull();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Edit rule for Car insurance",
      }),
    ).toBeInTheDocument();
  });

  test("rules still loading hold the pick, then open merge mode", async () => {
    candidates([sorted]);
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    server.use(
      http.get("/api/v1/rules", async () => {
        await gate;
        return HttpResponse.json([RULE]);
      }),
    );
    const user = renderPicker();
    const row = within(await list()).getByRole("button", {
      name: /INSURER EXAMPLE SA/,
    });
    await user.click(row);
    expect(row).toHaveAttribute("aria-busy", "true");
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull();
    release();
    expect(
      await screen.findByRole("dialog", {
        name: "Edit rule for Car insurance",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull();
  });
});

test("with Hide amounts on, payment amounts stay readable: they are what is being chosen", async () => {
  setHideAmounts(true);
  try {
    candidates();
    renderPicker();
    const rows = within(await list()).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("−€487.30");
    expect(within(rows[0] as HTMLElement).queryByText("hidden")).toBeNull();
    // The bill's estimate in the intro is a plan figure, blurred like the rest of the plan.
    expect(
      screen.getByText(/^Money out in March, closest to/),
    ).toHaveTextContent("hidden");
  } finally {
    setHideAmounts(false);
  }
});
