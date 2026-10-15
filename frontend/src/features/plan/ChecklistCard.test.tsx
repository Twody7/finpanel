import { screen, within } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
import { planFixture } from "./fixtures";
import type { Plan, Transfer } from "./api";
import { renderPlan } from "./testing";

const planned = (over: Partial<Transfer> = {}, plan: Partial<Plan> = {}) =>
  planFixture({
    status: "planned",
    ...plan,
    transfers: planFixture().transfers.map((t, i) => ({
      ...t,
      id: `t${i}`,
      ...(i === 2 ? over : {}),
    })),
  });

const checklist = async () =>
  screen.findByRole("region", { name: /transfer checklist/i });

test("a matched line shows its entry, and can be unticked", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planned({
          state: "matched",
          matched: {
            id: "x1",
            account_name: "Joint",
            description: "Crypto X Ltd",
            amount: "-1210.00",
            effective_date: "2026-10-05",
          },
        }),
      ),
    ),
    http.patch(
      "/api/v1/plan/:month/transfers/:id",
      async ({ request, params }) => {
        sent.push({ id: params.id, ...((await request.json()) as object) });
        return HttpResponse.json(planned());
      },
    ),
  );
  const { user } = renderPlan();
  const card = await checklist();
  expect(within(card).getByText(/crypto x ltd/i)).toBeInTheDocument();
  expect(within(card).getByText("Matched")).toBeInTheDocument();
  await user.click(within(card).getByRole("button", { name: /untick/i }));
  expect(sent).toEqual([{ id: "t2", state: "todo" }]);
  expect(await screen.findByText(/won.t be matched/i)).toBeInTheDocument();
});

test("a line can be ticked by hand or skipped", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () => HttpResponse.json(planned())),
    http.patch(
      "/api/v1/plan/:month/transfers/:id",
      async ({ request, params }) => {
        sent.push({ id: params.id, ...((await request.json()) as object) });
        return HttpResponse.json(planned());
      },
    ),
  );
  const { user } = renderPlan();
  const card = await checklist();
  const first = within(card).getAllByRole("listitem")[0]!;
  // Skip acts as much as Mark as done does: both are bordered buttons.
  for (const name of [/mark as done/i, /skip/i])
    expect(within(first).getByRole("button", { name })).toHaveClass(
      "border-border-strong",
    );
  await user.click(
    within(first).getByRole("button", { name: /mark as done/i }),
  );
  await user.click(within(first).getByRole("button", { name: /skip/i }));
  expect(sent).toEqual([
    { id: "t0", state: "manual" },
    { id: "t0", state: "skipped" },
  ]);
});

test("a manual or skipped line can be undone", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planned({ state: "skipped" })),
    ),
    http.patch(
      "/api/v1/plan/:month/transfers/:id",
      async ({ request, params }) => {
        sent.push({ id: params.id, ...((await request.json()) as object) });
        return HttpResponse.json(planned());
      },
    ),
  );
  const { user } = renderPlan();
  const card = await checklist();
  expect(within(card).getByText("Skipped")).toBeInTheDocument();
  await user.click(within(card).getByRole("button", { name: /undo/i }));
  expect(sent).toEqual([{ id: "t2", state: "todo" }]);
});

test("a ticked manual destination offers to update its balance", async () => {
  let recorded = false;
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planned({ state: "manual", can_record_balance: true })),
    ),
    http.post("/api/v1/plan/:month/transfers/:id/record-balance", () => {
      recorded = true;
      return HttpResponse.json(
        planned({ state: "manual", can_record_balance: false }),
      );
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /add €1,210\.00 to crypto/i }),
  );
  expect(recorded).toBe(true);
});

test("the balance offer names what the matched entry moved, not the planned amount", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planned({
          state: "matched",
          amount: "400.00",
          can_record_balance: true,
          matched: {
            id: "x1",
            account_name: "Joint",
            description: "Crypto X Ltd",
            amount: "-402.00",
            effective_date: "2026-10-05",
          },
        }),
      ),
    ),
  );
  renderPlan();
  expect(
    await screen.findByRole("button", { name: /add €402\.00 to crypto/i }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /add €400\.00/i })).toBeNull();
});

test("a closed month lists its transfers read-only, with what wasn't done", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planned(
          { state: "manual", can_record_balance: true },
          { month: "2026-09", status: "closed", plannable: false },
        ),
      ),
    ),
  );
  renderPlan("/plan?month=2026-09");
  const card = await screen.findByRole("region", { name: /^transfers$/i });
  expect(within(card).queryByRole("button")).toBeNull();
  expect(
    within(card).getByText("What September’s plan moved."),
  ).toBeInTheDocument();
  expect(within(card).getByText("1 of 3 done")).toBeInTheDocument();
  // A line still to do at closing wasn't done: never "To do" on a closed month.
  expect(within(card).getAllByText("Not done")).toHaveLength(2);
  expect(within(card).queryByText("To do")).toBeNull();
});

test("when every transfer is done the card says so at its foot", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planned({ state: "manual" }, { status: "done" })),
    ),
  );
  renderPlan();
  const card = await checklist();
  expect(
    within(card).getByText(/every transfer is done or skipped/i),
  ).toBeInTheDocument();
  expect(
    within(card).getByText(/you can close october from/i),
  ).toBeInTheDocument();
});

const salary = () => {
  const first = planFixture().incomes[0];
  if (!first) throw new Error("fixture has an income");
  return first;
};

test("while an estimated income hasn't arrived, the checklist says to wait for it", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planned(
          {},
          {
            incomes: [
              salary(),
              { ...salary(), rule_id: "r-bonus", label: "Bonus" },
            ],
          },
        ),
      ),
    ),
  );
  renderPlan();
  const card = await checklist();
  expect(
    within(card).getByText(
      "Salary and Bonus haven’t arrived yet. Make the transfers once they land, so the everyday account doesn’t run short.",
    ),
  ).toBeInTheDocument();
});

test("the note goes once the estimated income has arrived", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planned(
          {},
          {
            incomes: [
              { ...salary(), arrived: true, arrived_amount: "1990.00" },
            ],
          },
        ),
      ),
    ),
  );
  renderPlan();
  const card = await checklist();
  expect(within(card).queryByText(/arrived yet/i)).toBeNull();
});

test("one estimated income still to arrive is named on its own", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () => HttpResponse.json(planned())),
  );
  renderPlan();
  const card = await checklist();
  expect(
    within(card).getByText(
      "Salary hasn’t arrived yet. Make the transfers once it lands, so the everyday account doesn’t run short.",
    ),
  ).toBeInTheDocument();
});
