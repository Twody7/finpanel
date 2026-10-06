import { render, screen, waitFor } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import type { PlanCurrent } from "./api";
import { currentFixture } from "./fixtures";
import { PlanFigure } from "./PlanFigure";

function renderFigure(over: Partial<PlanCurrent>) {
  server.use(
    http.get("/api/v1/plan/current", () =>
      HttpResponse.json(currentFixture(over)),
    ),
  );
  return render(
    <TestProviders>
      <dl>
        <PlanFigure />
      </dl>
    </TestProviders>,
  );
}

test("the label links to the plan page", async () => {
  renderFigure({ status: "waiting" });
  const link = await screen.findByRole("link", { name: /october plan/i });
  expect(link).toHaveAttribute("href", "/plan");
});

test("waiting shows the estimate and says so", async () => {
  renderFigure({ status: "waiting", available: "1823.00" });
  expect(await screen.findByText(/waiting for income/i)).toBeInTheDocument();
  expect(screen.getByText("€1,823.00")).toBeInTheDocument();
});

test("ready shows what can be split", async () => {
  renderFigure({ status: "ready", available: "1823.00" });
  expect(await screen.findByText(/ready to split/i)).toBeInTheDocument();
  expect(screen.getByText("€1,823.00")).toBeInTheDocument();
});

test("ready but short says by how much", async () => {
  renderFigure({ status: "ready", available: "0.00", short: "120.00" });
  expect(
    await screen.findByText(/nothing to split — short by €120\.00/i),
  ).toBeInTheDocument();
  expect(screen.getByText("—")).toBeInTheDocument();
});

test("planned counts the transfers", async () => {
  renderFigure({ status: "planned", transfers_done: 3, transfers_total: 5 });
  expect(await screen.findByText("3 of 5")).toBeInTheDocument();
  expect(screen.getByText(/transfers done/i)).toBeInTheDocument();
});

test("done says all transfers are done", async () => {
  renderFigure({ status: "done", transfers_done: 5, transfers_total: 5 });
  expect(await screen.findByText("5 of 5")).toBeInTheDocument();
  expect(screen.getByText(/all transfers done/i)).toBeInTheDocument();
});

test("an open previous month gets a link of its own", async () => {
  renderFigure({ status: "planned", previous_open: "2026-09" });
  const link = await screen.findByRole("link", {
    name: /september not closed/i,
  });
  expect(link).toHaveAttribute("href", "/plan?month=2026-09");
});

test("ready and September open shows both lines", async () => {
  renderFigure({ status: "ready", previous_open: "2026-09" });
  expect(await screen.findByText(/ready to split/i)).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: /september not closed/i }),
  ).toBeInTheDocument();
});

test("nothing shows before the plan is set up", async () => {
  const { container } = renderFigure({ configured: false });
  await waitFor(() =>
    expect(container.querySelector("[aria-hidden]")).toBeNull(),
  );
  expect(screen.queryByRole("link")).toBeNull();
  expect(container.querySelector("dl")).toBeEmptyDOMElement();
});
