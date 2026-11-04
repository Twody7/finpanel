import { screen, waitFor, within } from "@testing-library/react";
import { formatMoney } from "@/shared/format";
import { http, HttpResponse, server } from "@/test/server";
import { billPayment, linkOut } from "@/features/expenses/fixtures";
import { planFixture } from "./fixtures";
import { renderPlan } from "./testing";

const bill = () => {
  const first = planFixture().bills[0];
  if (!first) throw new Error("fixture has a bill");
  return first;
};
const balance = () => {
  const first = planFixture().balances[0];
  if (!first) throw new Error("fixture has a balance");
  return first;
};

const card = async () =>
  screen.findByRole("region", { name: /available to split/i });

test("the breakdown adds up to what is available", async () => {
  renderPlan();
  const region = await card();
  for (const amount of [
    "€3,000.00",
    "€60.00",
    "€100.00",
    "€2,000.00",
    "€4,840.00",
  ]) {
    expect(within(region).getByText(amount)).toBeInTheDocument();
  }
  expect(within(region).getByText("Estimated")).toBeInTheDocument();
});

const income = () => {
  const first = planFixture().incomes[0];
  if (!first) throw new Error("fixture has an income");
  return first;
};

const confirmedTransfers = () =>
  planFixture().transfers.map((t, i) => ({ ...t, id: `t${i}` }));

test("income still to arrive is in the sum whenever it counts, right after the balance", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ status: "ready" })),
    ),
  );
  renderPlan();
  const region = await card();
  const sum = within(region)
    .getAllByRole("term")
    .map((x) => x.textContent);
  expect(sum[0]).toMatch(/everyday balance/i);
  expect(sum[1]).toMatch(/income still to arrive/i);
  expect(sum[2]).toMatch(/bills still to come/i);
  expect(
    within(region).getByText("€2,000.00", { selector: "dd" }),
  ).toBeTruthy();
});

test("with nothing still to arrive the sum has no income row", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "ready",
          incomes: [
            {
              ...income(),
              arrived: true,
              arrived_amount: "2000.00",
              counted_as_estimate: false,
            },
          ],
          breakdown: { ...planFixture().breakdown, incomes_expected: "0.00" },
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(within(region).queryByText(/income still to arrive/i)).toBeNull();
  expect(within(region).queryByText("Estimated")).toBeNull();
});

test("the Estimated badge follows the income still counted, not the status", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ status: "ready" })),
    ),
  );
  renderPlan();
  expect(within(await card()).getByText("Estimated")).toBeInTheDocument();
});

test("while waiting the incomes are listed in the Waiting card, not here", async () => {
  renderPlan();
  const region = await card();
  await screen.findByRole("region", { name: /waiting for income/i });
  expect(within(region).queryByText(/income this month/i)).toBeNull();
});

test("once ready, Income this month lists what is still to arrive, editable", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ status: "ready" })),
    ),
  );
  renderPlan();
  const region = await card();
  expect(
    within(region).getByRole("heading", { name: /income this month/i }),
  ).toBeInTheDocument();
  expect(
    within(region).getByText("1 to arrive · 0 arrived"),
  ).toBeInTheDocument();
  expect(
    within(region).getByText(
      /^not arrived yet · estimate, based on 3 months$/i,
    ),
  ).toBeInTheDocument();
  expect(
    within(region).getByRole("textbox", { name: /salary amount/i }),
  ).toHaveValue("2000.00");
});

test("an income that arrived says it is already in the balance", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "ready",
          incomes: [
            {
              ...income(),
              arrived: true,
              arrived_amount: "2013.40",
              counted_as_estimate: false,
            },
          ],
          breakdown: { ...planFixture().breakdown, incomes_expected: "0.00" },
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(
    within(region).getByText("Arrived · already in the balance"),
  ).toBeInTheDocument();
  expect(within(region).getByText("€2,013.40")).toBeInTheDocument();
  expect(
    within(region).getByText("0 to arrive · 1 arrived"),
  ).toBeInTheDocument();
  expect(within(region).queryByRole("textbox", { name: /salary/i })).toBeNull();
});

test("a confirmed plan says an income was counted as an estimate", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ status: "planned", transfers: confirmedTransfers() }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(
    within(region).getByText("Not arrived yet · counted as an estimate"),
  ).toBeInTheDocument();
  expect(within(region).queryByRole("textbox")).toBeNull();
  // Confirmed: the badge says so, never Estimated.
  expect(within(region).queryByText("Estimated")).toBeNull();
  expect(
    within(region).getByText(/income still to arrive/i),
  ).toBeInTheDocument();
});

test("an income that arrived after confirming says what it was counted as, when that differs", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          transfers: confirmedTransfers(),
          incomes: [
            {
              ...income(),
              amount: "1800.00",
              overridden: true,
              arrived: true,
              arrived_amount: "1765.20",
            },
            {
              ...income(),
              rule_id: "r-bonus",
              label: "Bonus",
              amount: "300.00",
              arrived: true,
              arrived_amount: "300.00",
            },
          ],
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(
    within(region).getByText("Arrived after confirming · counted as €1,800.00"),
  ).toBeInTheDocument();
  expect(within(region).getByText("€1,765.20")).toBeInTheDocument();
  // The same amount: nothing to add.
  expect(
    within(region).getByText("Arrived after confirming"),
  ).toBeInTheDocument();
});

test("a bill's amount is edited for this month only, and can be left out", async () => {
  const bodies: unknown[] = [];
  server.use(
    http.put("/api/v1/plan/:month/lines/:rule", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  const region = await card();
  const amount = within(region).getByRole("textbox", { name: /power amount/i });
  await user.clear(amount);
  await user.type(amount, "75{enter}");
  await user.click(within(region).getByRole("checkbox", { name: /^power$/i }));
  expect(bodies).toEqual([
    { amount: "75", included: true },
    { amount: null, included: false },
  ]);
});

test("an unticked bill keeps its amount and says it is not expected", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          bills: [{ ...bill(), included: false }],
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(
    within(region).getByText(/not expected this month/i),
  ).toBeInTheDocument();
  expect(
    within(region).getByRole("textbox", { name: /power amount/i }),
  ).toBeDisabled();
});

test("a paid bill shows what was paid and cannot be edited", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          bills: [
            {
              ...bill(),
              paid: true,
              paid_amount: "58.20",
            },
          ],
          breakdown: { ...planFixture().breakdown, bills_to_come: "0.00" },
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(within(region).getByText("€58.20")).toBeInTheDocument();
  expect(
    within(region).getByText(/already out of the balance/i),
  ).toBeInTheDocument();
  expect(within(region).queryByRole("checkbox")).toBeNull();
  expect(within(region).queryByRole("textbox")).toBeNull();
  expect(within(region).getByText(/0 to come · 1 paid/i)).toBeInTheDocument();
});

test("with no bills due it says so and points to Admin's Monthly plan", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ bills: [] })),
    ),
  );
  renderPlan();
  const region = await card();
  expect(within(region).getByText(/^No bills due this month\./)).toBeVisible();
  expect(
    within(region).getByRole("link", { name: "Admin → Monthly plan" }),
  ).toHaveAttribute("href", "/admin/plan");
});

test("one-off amounts are added with a name and an amount", async () => {
  let body: unknown;
  server.use(
    http.post("/api/v1/plan/:month/one-offs", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(
        planFixture({
          one_offs: [
            {
              id: "o1",
              label: "Wedding gift",
              amount: "150.00",
              category_id: null,
            },
          ],
        }),
      );
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /add one-off amount/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText(/name/i), "Wedding gift");
  await user.type(within(dialog).getByLabelText(/amount/i), "150");
  await user.click(within(dialog).getByRole("button", { name: /add/i }));
  expect(body).toEqual({
    label: "Wedding gift",
    amount: "150",
    category_id: null,
  });
  expect(await screen.findByText(/wedding gift/i)).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("the one-off dialog asks for a name and a positive amount", async () => {
  let posts = 0;
  server.use(
    http.post("/api/v1/plan/:month/one-offs", () => {
      posts += 1;
      return HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /add one-off amount/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText(/amount/i), "0");
  await user.click(within(dialog).getByRole("button", { name: /^add$/i }));
  expect(within(dialog).getByText(/give it a name/i)).toBeInTheDocument();
  expect(within(dialog).getByText(/amount above zero/i)).toBeInTheDocument();
  expect(posts).toBe(0);
});

test("a one-off is edited with only what changed", async () => {
  let body: unknown;
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          one_offs: [
            {
              id: "o1",
              label: "Gift",
              amount: "150.00",
              category_id: "c-food",
            },
          ],
        }),
      ),
    ),
    http.patch("/api/v1/plan/:month/one-offs/:id", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  await user.click(await screen.findByRole("button", { name: /edit gift/i }));
  const dialog = screen.getByRole("dialog");
  const amount = within(dialog).getByLabelText(/amount/i);
  await user.clear(amount);
  await user.type(amount, "175");
  await user.click(within(dialog).getByRole("button", { name: /^save$/i }));
  expect(body).toEqual({ amount: "175", clear_category: false });
});

test("removing a one-off offers undo, which adds it back", async () => {
  const added: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          one_offs: [
            { id: "o1", label: "Gift", amount: "150.00", category_id: null },
          ],
        }),
      ),
    ),
    http.delete("/api/v1/plan/:month/one-offs/:id", () =>
      HttpResponse.json(planFixture()),
    ),
    http.post("/api/v1/plan/:month/one-offs", async ({ request }) => {
      added.push(await request.json());
      return HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  await user.click(await screen.findByRole("button", { name: /remove gift/i }));
  await user.click(await screen.findByRole("button", { name: /^undo$/i }));
  expect(added).toEqual([
    { label: "Gift", amount: "150.00", category_id: null },
  ]);
});

test("short says by how much and offers no transfers", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "ready",
          transfers: [],
          breakdown: {
            ...planFixture().breakdown,
            available: "-120.00",
            short: "120.00",
          },
        }),
      ),
    ),
  );
  renderPlan();
  expect(await screen.findByText(/short by €120\.00/i)).toBeInTheDocument();
});

test("a confirmed plan is read-only and says it is as confirmed", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          transfers: planFixture().transfers.map((t, i) => ({
            ...t,
            id: `t${i}`,
          })),
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(within(region).getByText("As confirmed")).toBeInTheDocument();
  expect(within(region).queryByRole("textbox")).toBeNull();
  expect(within(region).queryByRole("checkbox")).toBeNull();
  expect(
    within(region).queryByRole("button", { name: /add one-off amount/i }),
  ).toBeNull();
});

test("an account without a balance is called out", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          balances: [{ ...balance(), balance: null }],
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  expect(within(region).getByText(/no balance yet$/i)).toBeInTheDocument();
  expect(
    within(region).getByText(/joint has no balance yet, so it counts as zero/i),
  ).toBeInTheDocument();
  expect(
    within(region).getByRole("link", { name: /go to accounts/i }),
  ).toHaveAttribute("href", "/admin/accounts");
});

test("two unnamed bills on one text are told apart by their amounts", async () => {
  const money = (v: string) =>
    formatMoney(v, "EUR", "en-GB", { signDisplay: "exceptZero" });
  const priced = (rule_id: string, value: string, label = "streamly") => ({
    ...bill(),
    rule_id,
    label,
    named: label !== "streamly",
    rule_amount: { value, currency: "EUR" },
  });
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          bills: [
            priced("r-films", "-9.99"),
            priced("r-music", "-4.99"),
            priced("r-family", "-12.99", "Family plan"),
          ],
        }),
      ),
    ),
  );
  renderPlan();
  const region = await card();
  for (const name of [
    `streamly at ${money("-9.99")}`,
    `streamly at ${money("-4.99")}`,
    "Family plan",
  ]) {
    expect(within(region).getByRole("checkbox", { name })).toBeInTheDocument();
    expect(within(region).getByText(name)).toBeInTheDocument();
  }
});

describe("bills with a schedule, and linking a payment", () => {
  const scheduled = (o: Partial<ReturnType<typeof bill>> = {}) => ({
    ...bill(),
    rule_id: "b-car",
    label: "Car insurance",
    category_id: null,
    estimate: "480.00",
    amount: "480.00",
    months: 0,
    schedule: { frequency: "yearly" as const, due_month: 3 },
    planned: true,
    basis: "entered" as const,
    ...o,
  });
  const PLANNED = {
    id: "b-car",
    label: "Car insurance",
    amount: "480.00",
    currency: "EUR",
    schedule: { frequency: "yearly", due_month: 3 },
  };
  const withBills = (bills: ReturnType<typeof bill>[], o = {}) =>
    server.use(
      http.get("/api/v1/plan/:month", () =>
        HttpResponse.json(planFixture({ bills, ...o })),
      ),
    );
  const PAYMENT = billPayment({
    effective_date: "2026-10-12",
    booking_date: "2026-10-12",
    counts_in_month: "2026-10",
  });
  const confirmed = {
    status: "planned" as const,
    transfers: confirmedTransfers(),
  };

  test("a scheduled bill says when it's due and what its estimate rests on", async () => {
    withBills([
      bill(),
      scheduled({ planned: false, basis: "last_payment", months: 1 }),
      scheduled({
        rule_id: "b-tax",
        label: "Quarterly tax",
        schedule: { frequency: "quarterly", due_month: 2 },
        planned: false,
        basis: "entered",
      }),
    ]);
    renderPlan();
    const region = await card();
    expect(
      within(region).getByText("Every year · March · Estimate: last payment"),
    ).toBeInTheDocument();
    expect(
      within(region).getByText(
        "Every 3 months · Feb, May, Aug, Nov · Amount you entered",
      ),
    ).toBeInTheDocument();
    // A monthly bill reads as it always has.
    expect(
      within(region).getByText("Estimate, based on 6 months"),
    ).toBeInTheDocument();
  });

  test("a bill added by hand offers Link payment, under its name", async () => {
    server.use(
      http.get("/api/v1/rules/bills", () => HttpResponse.json([PLANNED])),
    );
    withBills([bill(), scheduled()]);
    renderPlan();
    const region = await card();
    const button = await within(region).findByRole("button", {
      name: "Link payment to Car insurance",
    });
    expect(button).toHaveTextContent("Link payment");
    expect(
      within(region).getAllByRole("button", { name: /link payment/i }),
    ).toHaveLength(1);
  });

  test("a confirmed plan still offers Link payment on its read-only line", async () => {
    server.use(
      http.get("/api/v1/rules/bills", () => HttpResponse.json([PLANNED])),
    );
    withBills([scheduled()], confirmed);
    renderPlan();
    const region = await card();
    expect(within(region).queryByRole("textbox")).toBeNull();
    expect(
      await within(region).findByRole("button", {
        name: "Link payment to Car insurance",
      }),
    ).toBeInTheDocument();
  });

  test("a bill linked since the plan was confirmed has no Link payment", async () => {
    // The frozen line still says planned; the bill is no longer one added by hand.
    withBills([scheduled()], confirmed);
    renderPlan();
    const region = await card();
    await within(region).findByText("Car insurance");
    await waitFor(() =>
      expect(
        within(region).queryByRole("button", { name: /link payment/i }),
      ).toBeNull(),
    );
  });

  test("Link payment opens the month's payments for that bill", async () => {
    server.use(
      http.get("/api/v1/rules/bills", () => HttpResponse.json([PLANNED])),
      http.get("/api/v1/rules/bills/:id/candidates", () =>
        HttpResponse.json([]),
      ),
    );
    withBills([scheduled()]);
    const { user } = renderPlan();
    await user.click(
      await screen.findByRole("button", {
        name: "Link payment to Car insurance",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Link payment to Car insurance",
    });
    expect(
      await within(dialog).findByText("No money out in October yet."),
    ).toBeVisible();
  });

  test("a finished link closes both dialogs, says so and moves focus to the bills heading", async () => {
    let posted = false;
    server.use(
      http.get("/api/v1/rules/bills", () =>
        HttpResponse.json(posted ? [] : [PLANNED]),
      ),
      http.get("/api/v1/rules/bills/:id/candidates", () =>
        HttpResponse.json([
          {
            ...PAYMENT,
            classification: "categorised",
            category_id: "c-health",
          },
        ]),
      ),
      http.post("/api/v1/rules/preview", () =>
        HttpResponse.json({
          pattern: "insurer example sa",
          matches: 1,
          unsorted_in_month: 0,
          samples: [],
          already_sorted: 0,
          already_sorted_samples: [],
          overlaps: [],
          moves_month: 0,
          adoptable: [],
          adoptable_ids: [],
          adoptable_total: 0,
        }),
      ),
      http.post("/api/v1/rules/bills/:id/link", () => {
        posted = true;
        return HttpResponse.json(linkOut());
      }),
    );
    withBills([scheduled()]);
    const { user } = renderPlan();
    await user.click(
      await screen.findByRole("button", {
        name: "Link payment to Car insurance",
      }),
    );
    const picker = await screen.findByRole("dialog", {
      name: "Link payment to Car insurance",
    });
    await user.click(
      await within(picker).findByRole("button", { name: /INSURER EXAMPLE SA/ }),
    );
    const rule = await screen.findByRole("dialog", {
      name: "Create rule for Car insurance",
    });
    await user.click(within(rule).getByRole("button", { name: "Save rule" }));
    expect(
      await screen.findByText("Linked to Car insurance"),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("heading", { name: "Bills this month" }),
    ).toHaveFocus();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /link payment/i }),
      ).toBeNull(),
    );
  });
});
