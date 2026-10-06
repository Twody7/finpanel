import { screen, within } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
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

test("income still to arrive is not part of the sum once ready", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ status: "ready" })),
    ),
  );
  renderPlan();
  const region = await card();
  expect(within(region).queryByText(/income still to arrive/i)).toBeNull();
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

test("with no bills it points to the rules", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ bills: [] })),
    ),
  );
  renderPlan();
  const region = await card();
  expect(
    within(region).getByRole("link", { name: /expenses → rules/i }),
  ).toHaveAttribute("href", "/expenses/rules");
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
