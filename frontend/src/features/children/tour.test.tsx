import { render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { clickTargetsAreNavigation, missingSteps } from "@/test/tourTargets";
import { TOURS, tourForPath } from "@/app/tours/registry";
import {
  accountFixture,
  lineFixture,
  overviewFixture,
} from "@/features/investments/fixtures";
import type { Overview } from "@/features/investments/api";
import type { Child } from "./api";
import { ChildrenPage } from "./ChildrenPage";

const mira: Child = { id: "c-1", name: "Mira", holdings: 1, accounts: 1 };
const maria: Child = { id: "c-2", name: "Maria", holdings: 0, accounts: 0 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => vi.useRealTimers());

function show(children: Child[], overview: Overview, enabled = true) {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "navigation.enabled_pages",
          type: "json",
          is_secret: false,
          group: "general",
          label_key: "settings.navigation.pages",
          is_set: true,
          hint: null,
          value: enabled ? ["home", "children"] : ["home"],
        },
      ]),
    ),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({ enabled, children }),
    ),
    http.get("/api/v1/investments/overview", () => HttpResponse.json(overview)),
    http.get("/api/v1/investments/entries/recent", () =>
      HttpResponse.json({ items: [], next: null }),
    ),
    http.get("/api/v1/accounts", () => HttpResponse.json([accountFixture()])),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <ChildrenPage />
      </TestProviders>
    ),
  });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: "/children/{-$tab}",
  });
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route, admin]),
    history: createMemoryHistory({ initialEntries: ["/children"] }),
  });
  render(<RouterProvider router={router} />);
}

const empty = overviewFixture({ groups: [], split: [], owned_accounts: [] });

test("with no child, Add a child is the child step's target", async () => {
  show([], empty);
  await screen.findByRole("link", { name: /add a child/i });
  expect(missingSteps("children")).toEqual(["trade", "accounts"]);
  expect(clickTargetsAreNavigation("children")).toBe(true);
});

test("a child with nothing yet shows the child, trade and accounts steps", async () => {
  show([mira], empty);
  await screen.findByRole("link", { name: "Open Accounts" });
  expect(missingSteps("children")).toEqual([]);
});

test("with several children the step highlights the tab strip", async () => {
  show([mira, maria], empty);
  const strip = await screen.findByRole("tablist", { name: "Children" });
  expect(strip.parentElement).toHaveAttribute("data-tour", "children.child");
});

test("a child with holdings shows the trade button and the accounts card", async () => {
  show(
    [mira],
    overviewFixture({
      groups: [{ kind: "etf", value: "1200.00", lines: [lineFixture()] }],
      owned_accounts: [],
    }),
  );
  await screen.findByRole("table", { name: "Holdings" });
  expect(missingSteps("children")).toEqual([]);
});

test("switched off, no step but the opening card has a target", async () => {
  show([], empty, false);
  await screen.findByRole("heading", { name: "Children's savings is off" });
  expect(missingSteps("children")).toEqual(["child", "trade", "accounts"]);
});

test("the tour belongs to /children", () => {
  expect(TOURS.get("children")!.steps[0]).toMatchObject({ kind: "centred" });
  expect(tourForPath("/children/c-1")).toBe("children");
});
