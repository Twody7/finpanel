import { screen } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
import { TOURS, tourForPath } from "@/app/tours/registry";
import en from "@/shared/i18n/en.json";
import { planFixture } from "./fixtures";
import { renderPlan } from "./testing";

const plan = () => TOURS.get("plan")!;

test("the plan tour's steps, copy and paths", () => {
  expect(plan().steps.map((s) => s.id)).toEqual([
    "intro",
    "month",
    "roles",
    "how",
  ]);
  expect(plan().steps.find((s) => s.id === "how")).toMatchObject({
    kind: "centred",
    target: null,
  });
  expect(tourForPath("/plan")).toBe("plan");
  for (const s of plan().steps)
    expect(
      (en.tours.plan as unknown as Record<string, { title: string }>)[s.id]
        ?.title,
    ).toBeTruthy();
});

test("an unconfigured plan shows the month and roles hooks; roles is a link", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({ configured: false, transfers: [], balances: [] }),
      ),
    ),
  );
  renderPlan();
  const container = document.body;
  await screen.findByRole("link", { name: /go to accounts/i });
  expect(container.querySelector('[data-tour="plan.month"]')).not.toBeNull();
  const roles = container.querySelector('[data-tour="plan.roles"]');
  expect(roles?.tagName).toBe("A");
  expect(roles).toHaveAttribute("href", "/admin/accounts");
});
