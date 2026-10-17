import { screen, within } from "@testing-library/react";
import { http, HttpResponse, problem, server } from "@/test/server";
import { planFixture } from "./fixtures";
import { renderPlan } from "./testing";

const status = async () =>
  within(await screen.findByRole("status", { name: /plan status/i }));

test("confirm is disabled while waiting, and says why", async () => {
  renderPlan();
  const button = await screen.findByRole("button", { name: /confirm plan/i });
  expect(button).toBeDisabled();
  expect(
    screen.getByText(/once every expected income has arrived/i),
  ).toBeInTheDocument();
});

test("each destination shows its role, share and amount", async () => {
  renderPlan();
  const card = await screen.findByRole("region", { name: /^split$/i });
  expect(within(card).getByText("Saving")).toBeInTheDocument();
  expect(within(card).getByText("Savings")).toBeInTheDocument();
  expect(within(card).getByText("50%")).toBeInTheDocument();
  expect(within(card).getByText("€2,420.00")).toBeInTheDocument();
  const link = within(card).getByRole("link", { name: "Change shares" });
  expect(link).toHaveAttribute("href", "/admin/plan");
  // A move to another page: an underlined link, not a button.
  expect(link).toHaveClass("link");
});

test("with a previous month open, confirming asks first and sends nothing until Plan anyway", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ status: "ready", previous_open: "2026-09" }),
      ),
    ),
    http.post("/api/v1/plan/:month/confirm", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(planFixture({ status: "planned" }));
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /confirm plan/i }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(sent).toEqual([]);
  expect(
    within(dialog).getByRole("heading", {
      name: /september isn.t closed yet/i,
    }),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByRole("button", { name: /^cancel$/i }),
  ).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: /^close september$/i }),
  ).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: /plan anyway/i }),
  );
  expect(sent).toEqual([{ acknowledge_open_previous: true }]);
  expect((await status()).getByText(/planned/i)).toBeInTheDocument();
});

test("a 409 from another tab opens the same dialog, then plans anyway", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ status: "ready", previous_open: null })),
    ),
    http.post("/api/v1/plan/:month/confirm", async ({ request }) => {
      const body = (await request.json()) as {
        acknowledge_open_previous: boolean;
      };
      sent.push(body);
      return body.acknowledge_open_previous
        ? HttpResponse.json(planFixture({ status: "planned" }))
        : problem(409, "previous-month-open", "2026-09 isn't closed yet");
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /confirm plan/i }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByRole("heading", {
      name: /september isn.t closed yet/i,
    }),
  ).toBeInTheDocument();
  await user.click(
    within(dialog).getByRole("button", { name: /plan anyway/i }),
  );
  expect(sent).toEqual([
    { acknowledge_open_previous: false },
    { acknowledge_open_previous: true },
  ]);
  expect((await status()).getByText(/planned/i)).toBeInTheDocument();
});

test("Cancel in the gate sends nothing and closes it", async () => {
  let posts = 0;
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ status: "ready", previous_open: "2026-09" }),
      ),
    ),
    http.post("/api/v1/plan/:month/confirm", () => {
      posts += 1;
      return HttpResponse.json(planFixture({ status: "planned" }));
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /confirm plan/i }),
  );
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: /^cancel$/i }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(posts).toBe(0);
});

test("a plain confirm sends no acknowledgement", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ status: "ready" })),
    ),
    http.post("/api/v1/plan/:month/confirm", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(planFixture({ status: "planned" }));
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /confirm plan/i }),
  );
  expect(sent).toEqual([{ acknowledge_open_previous: false }]);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("shares that don't add up block confirming", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ status: "ready", shares_total: "90.00" }),
      ),
    ),
  );
  renderPlan();
  expect(
    await screen.findByRole("button", { name: /confirm plan/i }),
  ).toBeDisabled();
  expect(screen.getByText(/add up to 100%/i)).toBeInTheDocument();
});

test("no destinations blocks confirming with its own reason", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ status: "ready", shares_total: "0.00", transfers: [] }),
      ),
    ),
  );
  renderPlan();
  expect(
    await screen.findByRole("button", { name: /confirm plan/i }),
  ).toBeDisabled();
  expect(
    screen.getByText(/add a savings or investing account to split into/i),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", {
      name: /give an account the savings or investing role on the accounts tab/i,
    }),
  ).toHaveAttribute("href", "/admin/accounts");
});

test("short still lets you confirm, and says there is nothing to split", async () => {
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
  expect(
    await screen.findByRole("button", { name: /confirm plan/i }),
  ).toBeEnabled();
  expect(screen.getByText(/nothing to split this month/i)).toBeInTheDocument();
});

test("rounding leaves a note about what stays in everyday", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "ready",
          rounding_step: "10",
          breakdown: { ...planFixture().breakdown, remainder: "4.00" },
        }),
      ),
    ),
  );
  renderPlan();
  expect(
    await screen.findByText(
      /rounding the total down to €10 before the split leaves €4\.00 in everyday/i,
    ),
  ).toBeInTheDocument();
});

test("reopen shows only while the plan can be reopened", async () => {
  const transfers = planFixture().transfers.map((t, i) => ({
    ...t,
    id: `t${i}`,
  }));
  let reopened = false;
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ status: "planned", can_reopen: true, transfers }),
      ),
    ),
    http.post("/api/v1/plan/:month/reopen", () => {
      reopened = true;
      return HttpResponse.json(planFixture({ status: "ready" }));
    }),
  );
  const { user } = renderPlan();
  await user.click(await screen.findByRole("button", { name: /reopen plan/i }));
  expect(reopened).toBe(true);
  expect(
    await screen.findByRole("button", { name: /confirm plan/i }),
  ).toHaveFocus();
});

test("a confirmed plan says when it was confirmed", async () => {
  const transfers = planFixture().transfers.map((t, i) => ({
    ...t,
    id: `t${i}`,
  }));
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          can_reopen: true,
          confirmed_at: "2026-10-03T12:00:00Z",
          transfers,
        }),
      ),
    ),
  );
  renderPlan();
  const card = await screen.findByRole("region", { name: /^split$/i });
  expect(
    await within(card).findByText(/^confirmed on 3 oct/i),
  ).toBeInTheDocument();
  expect(within(card).queryByText(/plan confirmed/i)).toBeNull();
});

test("when a transfer is done the plan can't be reopened, and says so", async () => {
  const transfers = planFixture().transfers.map((t, i) => ({
    ...t,
    id: `t${i}`,
    state: i === 0 ? ("manual" as const) : t.state,
  }));
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ status: "planned", can_reopen: false, transfers }),
      ),
    ),
  );
  renderPlan();
  expect(
    await screen.findByText(/a transfer is already done/i),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /reopen/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /confirm plan/i }),
  ).not.toBeInTheDocument();
});

test("a plan confirmed while short says there was nothing to split", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          transfers: [],
          shares_total: "0.00",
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
  expect(
    await screen.findByText(/nothing to split this month/i),
  ).toBeInTheDocument();
  expect(screen.queryByText(/no savings or investing account yet/i)).toBeNull();
  expect(screen.queryByRole("button", { name: /confirm plan/i })).toBeNull();
});

test("before Confirm, an estimate in the sum is called out with its amount", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(planFixture({ status: "ready" })),
    ),
  );
  renderPlan();
  const card = await screen.findByRole("region", { name: /^split$/i });
  expect(
    within(card).getByText(
      /includes €2,000\.00 of income that hasn.t arrived yet\. make the transfers once it lands\./i,
    ),
  ).toBeInTheDocument();
});

test("no estimate note while waiting or with nothing still to arrive", async () => {
  renderPlan();
  const waiting = await screen.findByRole("region", { name: /^split$/i });
  expect(within(waiting).queryByText(/hasn.t arrived yet/i)).toBeNull();
});

test("no estimate note once every income is in", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "ready",
          breakdown: { ...planFixture().breakdown, incomes_expected: "0.00" },
        }),
      ),
    ),
  );
  renderPlan();
  const card = await screen.findByRole("region", { name: /^split$/i });
  expect(within(card).queryByText(/hasn.t arrived yet/i)).toBeNull();
});

test("the estimate note's amount is hidden with Hide amounts", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    server.use(
      http.get("/api/v1/plan/:month", () =>
        HttpResponse.json(planFixture({ status: "ready" })),
      ),
    );
    renderPlan();
    const card = await screen.findByRole("region", { name: /^split$/i });
    const note = (await within(card).findByText(/hasn.t arrived yet/i)).closest(
      "div",
    )!;
    expect(within(note).getByText("€2,000.00")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  } finally {
    localStorage.removeItem("finpanel.hideAmounts");
  }
});

test("a confirmed, plannable plan keeps Change shares and says when it applies", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          can_reopen: true,
          plannable: true,
          confirmed_at: "2026-10-03T12:00:00Z",
        }),
      ),
    ),
  );
  renderPlan();
  const card = await screen.findByRole("region", { name: /^split$/i });
  const link = await within(card).findByRole("link", {
    name: "Change shares",
  });
  expect(link).toHaveAttribute("href", "/admin/plan");
  expect(link).toHaveClass("link");
  expect(
    within(card).getByText(/new shares apply from the next plan\./i),
  ).toBeInTheDocument();
});

test("a past month hides Change shares and the next-plan note", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          status: "planned",
          can_reopen: false,
          plannable: false,
          confirmed_at: "2026-09-03T12:00:00Z",
        }),
      ),
    ),
  );
  renderPlan();
  const card = await screen.findByRole("region", { name: /^split$/i });
  await within(card).findByText(/^confirmed on/i);
  expect(
    within(card).queryByRole("link", { name: "Change shares" }),
  ).toBeNull();
  expect(within(card).queryByText(/new shares apply/i)).toBeNull();
});
