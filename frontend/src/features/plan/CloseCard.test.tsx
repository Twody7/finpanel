import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
import { planFixture } from "./fixtures";
import { renderPlan } from "./testing";

test("closing lists what is still open and confirms Close anyway", async () => {
  let closed = false;
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          month: "2026-09",
          plannable: false,
          status: "planned",
          close: {
            ...planFixture().close,
            closable: true,
            open_unsorted: 3,
            open_transfers: 1,
          },
        }),
      ),
    ),
    http.post("/api/v1/plan/:month/close", () => {
      closed = true;
      return HttpResponse.json(
        planFixture({ month: "2026-09", status: "closed" }),
      );
    }),
  );
  const { user } = renderPlan("/plan?month=2026-09");
  const card = await screen.findByRole("region", { name: /close september/i });
  const link = within(card).getByRole("link", { name: /3 .*to categorise/i });
  expect(link).toHaveAttribute("href", expect.stringContaining("/expenses"));
  expect(link).toHaveAttribute("href", expect.stringContaining("view=triage"));
  expect(link).toHaveAttribute(
    "href",
    expect.stringContaining("month=2026-09"),
  );
  expect(
    within(card).getByRole("link", { name: /1 transfer still to do/i }),
  ).toHaveAttribute("href", "#checklist");
  expect(within(card).getByText(/update them/i)).toBeInTheDocument();
  expect(screen.queryByText(/re-?close/i)).toBeNull();
  await user.click(within(card).getByRole("button", { name: /close anyway/i }));
  const dialog = screen.getByRole("dialog");
  expect(
    within(dialog).getByText(/you can update them later/i),
  ).toBeInTheDocument();
  expect(within(dialog).queryByText(/re-?close/i)).toBeNull();
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /^close september$/i,
    }),
  );
  expect(closed).toBe(true);
});

test("with nothing open, Close needs no confirmation", async () => {
  let closed = false;
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          month: "2026-09",
          plannable: false,
          status: "done",
          close: { ...planFixture().close, closable: true },
        }),
      ),
    ),
    http.post("/api/v1/plan/:month/close", () => {
      closed = true;
      return HttpResponse.json(
        planFixture({ month: "2026-09", status: "closed" }),
      );
    }),
  );
  const { user } = renderPlan("/plan?month=2026-09");
  const card = await screen.findByRole("region", { name: /close september/i });
  expect(within(card).getByText(/nothing left open/i)).toBeInTheDocument();
  await user.click(
    within(card).getByRole("button", { name: /^close september$/i }),
  );
  expect(closed).toBe(true);
});

test("a never-confirmed past month shows only the Close card", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          month: "2026-09",
          plannable: false,
          status: "waiting",
          close: { ...planFixture().close, closable: true },
        }),
      ),
    ),
  );
  renderPlan("/plan?month=2026-09");
  const card = await screen.findByRole("region", { name: /close september/i });
  expect(
    within(card).getByText(/no plan was confirmed for september/i),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: /available to split/i }),
  ).toBeNull();
  expect(screen.queryByRole("region", { name: /^split$/i })).toBeNull();
});

test("the current month has no Close card", async () => {
  renderPlan();
  await screen.findByRole("region", { name: /waiting for income/i });
  expect(screen.queryByRole("region", { name: /close october/i })).toBeNull();
});

const closedPlan = (over = {}) =>
  planFixture({
    month: "2026-09",
    plannable: false,
    status: "closed",
    close: {
      ...planFixture().close,
      closable: true,
      closed_at: "2026-10-02T09:00:00Z",
      spent: "1200.00",
      income: "3000.00",
      net: "1800.00",
      changed: true,
      changes: [
        {
          category_id: "c-food",
          before: "-12.00",
          after: "-50.00",
          delta: "-38.00",
        },
        { category_id: "gone", before: "0.00", after: "5.00", delta: "5.00" },
      ],
      ...over,
    },
  });

test("changes since closing are listed with Update figures", async () => {
  let updated = false;
  server.use(
    http.get("/api/v1/plan/:month", () => HttpResponse.json(closedPlan())),
    http.post("/api/v1/plan/:month/reclose", () => {
      updated = true;
      return HttpResponse.json(
        closedPlan({
          changed: false,
          changes: [],
          closed_at: "2026-10-06T09:00:00Z",
        }),
      );
    }),
  );
  const { user } = renderPlan("/plan?month=2026-09");
  expect(await screen.findByText(/changed since closing/i)).toBeInTheDocument();
  const card = screen.getByRole("region", { name: /september at closing/i });
  expect(within(card).getByText("Food")).toBeInTheDocument();
  expect(within(card).getByText("−€38.00")).toBeInTheDocument();
  expect(within(card).getByText(/a deleted category/i)).toBeInTheDocument();
  expect(
    within(card).getByText(/figures as of 2 oct 2026/i),
  ).toBeInTheDocument();
  expect(
    within(card).getByRole("link", { name: /see september in expenses/i }),
  ).toHaveAttribute("href", expect.stringContaining("/expenses/overview"));
  expect(screen.queryByText(/re-?close/i)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Update figures" }));
  expect(updated).toBe(true);
  expect(
    await screen.findByText("September’s figures updated"),
  ).toBeInTheDocument();
  expect(screen.queryByText(/changed since closing/i)).toBeNull();
  expect(
    within(card).getByText(/figures as of 6 oct 2026/i),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: /september at closing/i }),
    ).toHaveFocus(),
  );
});

test("each change says what it was and is now", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () => HttpResponse.json(closedPlan())),
  );
  renderPlan("/plan?month=2026-09");
  await screen.findByText(/changed since closing/i);
  const card = screen.getByRole("region", { name: /september at closing/i });
  expect(card.textContent).not.toContain("{{");
  expect(
    within(card).getByText(/^was −€12\.00, now −€50\.00$/),
  ).toBeInTheDocument();
  expect(
    within(card).getByText(/^was €0\.00, now €5\.00$/),
  ).toBeInTheDocument();
});

test("with Hide amounts on, a change's before and after are hidden too", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    server.use(
      http.get("/api/v1/plan/:month", () => HttpResponse.json(closedPlan())),
    );
    renderPlan("/plan?month=2026-09");
    await screen.findByText(/changed since closing/i);
    const card = screen.getByRole("region", { name: /september at closing/i });
    expect(card.textContent).not.toContain("{{");
    const wasNow = within(card).getAllByText(/^was/)[0]!;
    // Both figures sit behind the blur, each read out as "hidden".
    expect(within(wasNow).getAllByText("hidden")).toHaveLength(2);
    for (const figure of ["−€12.00", "−€50.00"]) {
      expect(within(wasNow).getByText(figure)).toHaveAttribute(
        "aria-hidden",
        "true",
      );
    }
  } finally {
    localStorage.removeItem("finpanel.hideAmounts");
  }
});

test("an unchanged closed month shows its snapshot and no Update figures", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(closedPlan({ changed: false, changes: [] })),
    ),
  );
  renderPlan("/plan?month=2026-09");
  const card = await screen.findByRole("region", {
    name: /september at closing/i,
  });
  expect(within(card).getByText("+€1,800.00")).toBeInTheDocument();
  // A figure never breaks inside a number: on a phone the row wraps (Net on its own line)
  // and the figures step down a size instead. jsdom proves the classes, not the geometry.
  const stats = within(card).getByText("Spent").closest("dl")!;
  expect(stats).toHaveClass("grid-cols-2", "sm:grid-cols-3");
  for (const value of stats.querySelectorAll("dd")) {
    expect(value).toHaveClass("whitespace-nowrap", "text-xl", "sm:text-2xl");
  }
  expect(screen.queryByRole("button", { name: /update figures/i })).toBeNull();
  expect(screen.queryByText(/re-?close/i)).toBeNull();
});
