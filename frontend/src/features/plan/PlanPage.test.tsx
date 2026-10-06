import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
import { addMonths, currentMonth } from "@/features/expenses/month";
import { planFixture } from "./fixtures";
import { renderPlan } from "./testing";

const status = async () =>
  within(await screen.findByRole("status", { name: /plan status/i }));

test("the page names the month and its status", async () => {
  renderPlan("/plan?month=2026-10");
  expect(
    await screen.findByRole("heading", { name: /monthly plan/i, level: 1 }),
  ).toBeInTheDocument();
  expect((await status()).getByText(/waiting for income/i)).toBeInTheDocument();
  expect(
    await screen.findByText(/0 of 1 incomes arrived/i),
  ).toBeInTheDocument();
  expect(screen.getByText(/october 2026/i)).toBeInTheDocument();
});

test("the month arrows stop at next month", async () => {
  const next = addMonths(currentMonth(), 1);
  const { user } = renderPlan(`/plan?month=${next}`);
  const arrow = await screen.findByRole("button", { name: /next month/i });
  expect(arrow).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /previous month/i }));
  expect(
    await screen.findByRole("button", { name: /next month/i }),
  ).toBeEnabled();
});

test("without an everyday account the page points to Admin", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ configured: false, transfers: [], balances: [] }),
      ),
    ),
  );
  renderPlan();
  const link = await screen.findByRole("link", {
    name: /set up the monthly plan/i,
  });
  expect(link).toHaveAttribute("href", "/admin/plan");
  expect(
    screen.getByText(/no accounts in the routine yet/i),
  ).toBeInTheDocument();
});

test("a closed past month is read-only", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          month: "2026-08",
          plannable: false,
          status: "closed",
          close: {
            ...planFixture().close,
            closed_at: "2026-10-02T09:00:00Z",
          },
        }),
      ),
    ),
  );
  renderPlan("/plan?month=2026-08");
  expect((await status()).getByText(/^closed$/i)).toBeInTheDocument();
  expect(
    (await status()).getByText(/^figures as of 2 oct 2026\.$/i),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /confirm plan/i }),
  ).not.toBeInTheDocument();
});

test("a past month that was never confirmed says so", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ month: "2026-08", plannable: false, status: "waiting" }),
      ),
    ),
  );
  renderPlan("/plan?month=2026-08");
  const s = await status();
  expect(await s.findByText(/not planned/i)).toBeInTheDocument();
  expect(s.getByText(/august isn.t closed yet/i)).toBeInTheDocument();
});

test("a planned month counts its transfers", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          transfers: planFixture().transfers.map((t, i) => ({
            ...t,
            state: i === 0 ? "manual" : "todo",
          })),
        }),
      ),
    ),
  );
  renderPlan("/plan?month=2026-10");
  const s = await status();
  expect(await s.findByText(/^planned$/i)).toBeInTheDocument();
  expect(s.getByText(/1 of 3 transfers done/i)).toBeInTheDocument();
});

test("a failed load says so and can be retried", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/plan/:month", () => {
      calls += 1;
      return calls === 1
        ? HttpResponse.json({ title: "boom", status: 500 }, { status: 500 })
        : HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /couldn.t load the plan/i,
  );
  await user.click(screen.getByRole("button", { name: /try again/i }));
  expect(
    await (await status()).findByText(/waiting for income/i),
  ).toBeInTheDocument();
});

test("peer cards share a stretched row, and the right stack's last card takes the slack", async () => {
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
  renderPlan("/plan?month=2026-10");
  // jsdom computes no layout: this encodes the rule; the browser check proves the edges.
  const available = await screen.findByRole("region", {
    name: /available to split/i,
  });
  const checklist = screen.getByRole("region", { name: /transfer checklist/i });
  const split = screen.getByRole("region", { name: /^split$/i });
  const row = available.parentElement!;
  expect(row).not.toHaveClass("items-start");
  expect(row.className).toContain("xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]");
  expect(available).toHaveClass("h-full");
  const stack = split.parentElement!;
  expect(stack.parentElement).toBe(row);
  expect(stack.lastElementChild).toBe(checklist);
  expect(checklist).toHaveClass("flex-1");
  expect(split).not.toHaveClass("flex-1");
  expect(stack.className).not.toContain("sticky");
});

test("while waiting the Waiting card spans the page above the Available | Split row", async () => {
  renderPlan("/plan?month=2026-10");
  const waiting = await screen.findByRole("region", {
    name: /waiting for income/i,
  });
  const available = screen.getByRole("region", { name: /available to split/i });
  const row = available.parentElement!;
  const split = screen.getByRole("region", { name: /^split$/i });
  expect(waiting.parentElement).not.toBe(row);
  expect(row.contains(waiting)).toBe(false);
  // Split is the right cell's only card: it takes the cell's height (flex-1 in the same stack
  // that holds the checklist once confirmed, so Confirm -> Reopen keeps focus).
  expect(split.parentElement!.parentElement).toBe(row);
  expect(split).toHaveClass("flex-1");
});

test("after Start anyway the incomes stay on the plan, still counted", async () => {
  server.use(
    http.post("/api/v1/plan/:month/start-anyway", () =>
      HttpResponse.json(planFixture({ status: "ready" })),
    ),
  );
  const { user } = renderPlan("/plan?month=2026-10");
  const waiting = await screen.findByRole("region", {
    name: /waiting for income/i,
  });
  await user.click(
    within(waiting).getByRole("button", { name: /start anyway/i }),
  );
  const s = await status();
  expect(await s.findByText(/ready to split/i)).toBeInTheDocument();
  expect(
    s.getByText(
      "1 income is still an estimate. Check the figures, then confirm the plan.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: /waiting for income/i }),
  ).toBeNull();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: /available to split/i }),
    ).toHaveFocus(),
  );
  const available = screen.getByRole("region", { name: /available to split/i });
  expect(
    within(available).getByRole("heading", { name: /income this month/i }),
  ).toBeInTheDocument();
  expect(within(available).getByText(/^not arrived yet/i)).toBeInTheDocument();
  expect(
    within(available).getByRole("textbox", { name: /salary amount/i }),
  ).toBeEnabled();
  expect(
    within(available).getByText(/income still to arrive/i),
  ).toBeInTheDocument();
});

test("a ready plan with every income in keeps the plain sentence", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "ready",
          incomes: [
            {
              ...planFixture().incomes[0]!,
              arrived: true,
              arrived_amount: "2000.00",
              counted_as_estimate: false,
            },
          ],
        }),
      ),
    ),
  );
  renderPlan("/plan?month=2026-10");
  expect(
    await (
      await status()
    ).findByText("Check the figures, then confirm the plan."),
  ).toBeInTheDocument();
});

test("a planned month says how many incomes are still to arrive", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          transfers: planFixture().transfers.map((t, i) => ({
            ...t,
            id: `t${i}`,
            state: i === 0 ? "manual" : "todo",
          })),
        }),
      ),
    ),
  );
  renderPlan("/plan?month=2026-10");
  expect(
    await (
      await status()
    ).findByText("1 of 3 transfers done. 1 income still to arrive."),
  ).toBeInTheDocument();
});
