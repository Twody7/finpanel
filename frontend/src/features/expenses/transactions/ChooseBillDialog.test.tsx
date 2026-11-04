import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { http, HttpResponse, problem, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { setHideAmounts } from "@/shared/privacy";
import type { PlannedBill, Rule } from "../api";
import { BILL, billPayment, linkOut } from "../fixtures";
import { ChooseBillDialog } from "./ChooseBillDialog";

const TAX: PlannedBill = {
  id: "b-tax",
  label: "Quarterly tax",
  amount: "120.00",
  currency: "EUR",
  schedule: { frequency: "quarterly", due_month: 2 },
};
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

function Harness({
  row = billPayment(),
  onLinked,
}: {
  row?: ReturnType<typeof billPayment>;
  onLinked?: () => void;
}) {
  const [open, setOpen] = useState(true);
  return open ? (
    <ChooseBillDialog
      open
      onClose={() => setOpen(false)}
      onLinked={onLinked}
      bills={[BILL, TAX]}
      row={row}
      month="2026-03"
    />
  ) : null;
}

function renderChooser(props: Parameters<typeof Harness>[0] = {}) {
  server.use(
    http.get("/api/v1/rules", () => HttpResponse.json([RULE])),
    http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
  );
  const user = userEvent.setup();
  render(
    <TestProviders>
      <Harness {...props} />
    </TestProviders>,
  );
  return user;
}

const list = () => screen.findByRole("list", { name: "Recurring bills" });

test("it names the entry and lists each bill with its schedule and amount, focus on the first", async () => {
  renderChooser();
  const dialog = await screen.findByRole("dialog", {
    name: "Link to recurring bill",
  });
  expect(
    within(dialog).getByText("12 Mar · INSURER EXAMPLE SA · −€487.30"),
  ).toBeInTheDocument();
  const buttons = within(await list()).getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual([
    "Car insuranceEvery year · March€480.00",
    "Quarterly taxEvery 3 months · Feb, May, Aug, Nov€120.00",
  ]);
  await waitFor(() => expect(buttons[0]).toHaveFocus());
});

test("choosing a bill opens the rule dialog in link mode; Cancel comes back with it marked", async () => {
  const user = renderChooser();
  await user.click(
    within(await list()).getByRole("button", { name: /Quarterly tax/ }),
  );
  const rule = await screen.findByRole("dialog", {
    name: "Create rule for Quarterly tax",
  });
  await user.click(within(rule).getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Quarterly tax" }),
    ).toBeNull(),
  );
  const row = within(await list()).getByRole("button", {
    name: /Quarterly tax/,
  });
  expect(row).toHaveAttribute("aria-current", "true");
  expect(row).toHaveFocus();
});

test("saving closes both dialogs and says it linked", async () => {
  server.use(
    http.post("/api/v1/rules/bills/:id/link", () =>
      HttpResponse.json(linkOut()),
    ),
  );
  const onLinked = vi.fn();
  const user = renderChooser({
    onLinked,
    row: billPayment({
      classification: "categorised",
      category_id: "c-health",
    }),
  });
  await user.click(
    within(await list()).getByRole("button", { name: /Car insurance/ }),
  );
  const rule = await screen.findByRole("dialog", {
    name: "Create rule for Car insurance",
  });
  await user.click(within(rule).getByRole("button", { name: "Save rule" }));
  await waitFor(() => expect(onLinked).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

describe("an entry a rule categorised always links into that rule", () => {
  const sorted = billPayment({
    classification: "categorised",
    category_id: "c-health",
    triage_source: "rule",
    rule: { id: "r-ins", pattern: "insurer example", label: null },
  });

  test("it opens merge mode, never link", async () => {
    const user = renderChooser({ row: sorted });
    await user.click(
      within(await list()).getByRole("button", { name: /Car insurance/ }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Edit rule for Car insurance",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull();
  });

  test("rules still loading hold the pick", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const user = userEvent.setup();
    server.use(
      http.get("/api/v1/rules", async () => {
        await gate;
        return HttpResponse.json([RULE]);
      }),
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    );
    render(
      <TestProviders>
        <Harness row={sorted} />
      </TestProviders>,
    );
    const bill = within(await list()).getByRole("button", {
      name: /Car insurance/,
    });
    await user.click(bill);
    expect(bill).toHaveAttribute("aria-busy", "true");
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull();
    release();
    expect(
      await screen.findByRole("dialog", {
        name: "Edit rule for Car insurance",
      }),
    ).toBeInTheDocument();
  });

  test("rules that fail to load stop the pick; Try again opens merge mode", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/rules", () => {
        calls += 1;
        return calls === 1
          ? problem(500, "internal", "The database is unavailable")
          : HttpResponse.json([RULE]);
      }),
      http.post("/api/v1/rules/preview", () => HttpResponse.json(preview)),
    );
    const user = userEvent.setup();
    render(
      <TestProviders>
        <Harness row={sorted} />
      </TestProviders>,
    );
    await user.click(
      within(await list()).getByRole("button", { name: /Car insurance/ }),
    );
    const alert = await screen.findByRole("alert");
    expect(
      screen.queryByRole("dialog", { name: "Create rule for Car insurance" }),
    ).toBeNull();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Edit rule for Car insurance",
      }),
    ).toBeInTheDocument();
  });
});

test("with Hide amounts on, a bill's planned amount is blurred", async () => {
  setHideAmounts(true);
  try {
    renderChooser();
    const first = within(await list()).getAllByRole("button")[0] as HTMLElement;
    expect(first).toHaveTextContent("hidden");
  } finally {
    setHideAmounts(false);
  }
});
