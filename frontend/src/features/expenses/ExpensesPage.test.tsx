import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts } from "./fixtures";
import { renderExpenses } from "./testing";

test("shows the heading, the month and four tabs", async () => {
  renderExpenses("/expenses?month=2026-09");
  expect(
    await screen.findByRole("heading", { name: "Expenses" }),
  ).toBeInTheDocument();
  expect(screen.getByText("September 2026")).toBeInTheDocument();
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
    "Transactions",
    "Overview",
    "Rules",
    "Import",
  ]);
});

test("lands on the latest month that still has entries to sort", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ latest_unsorted_month: "2026-08" })),
    ),
  );
  const { router } = renderExpenses("/expenses");
  expect(await screen.findByText("August 2026")).toBeInTheDocument();
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ month: "2026-08" }),
  );
});

test("the month survives a tab change and the switcher moves it", async () => {
  const { router, user } = renderExpenses("/expenses?month=2026-09");
  await user.click(await screen.findByRole("tab", { name: "Rules" }));
  expect(router.state.location.pathname).toBe("/expenses/rules");
  expect(router.state.location.search).toMatchObject({ month: "2026-09" });
  await user.click(screen.getByRole("button", { name: "Previous month" }));
  expect(router.state.location.search).toMatchObject({ month: "2026-08" });
});

test("the switcher reaches a later month that still has entries to sort", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ latest_unsorted_month: "2026-11" })),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-10");
  const next = await screen.findByRole("button", { name: "Next month" });
  await waitFor(() => expect(next).toBeEnabled());
  await user.click(next);
  expect(await screen.findByText("November 2026")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
  vi.useRealTimers();
});
