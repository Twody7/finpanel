import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AdminPage } from "./AdminPage";

function showAt(path: string) {
  const rootRoute = createRootRoute();
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
    component: () => (
      <TestProviders>
        <AdminPage />
      </TestProviders>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([admin]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  server.use(
    http.get("/api/v1/jobs", () => HttpResponse.json([])),
    http.get("/api/v1/audit", () => HttpResponse.json({ items: [], total: 0 })),
  );
});

// Each section is its own URL, so the sections are navigation links, not ARIA tabs.
test("the sections are links in a named nav, not a tab strip", async () => {
  showAt("/admin");
  expect(
    await screen.findByRole("heading", { level: 1, name: "Admin" }),
  ).toBeInTheDocument();
  const nav = screen.getByRole("navigation", { name: /admin sections/i });
  const links = within(nav).getAllByRole("link");
  expect(links.map((l) => l.textContent)).toEqual([
    "General",
    "Accounts",
    "Monthly plan",
    "Categories",
    "Trackers",
    "Security",
    "Backups",
    "Integrations",
    "Jobs",
    "Audit",
  ]);
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  // Grouped: what the household owns, then the system behind it.
  expect(within(nav).getByRole("list", { name: "Household" })).toBeVisible();
  expect(within(nav).getByRole("list", { name: "System" })).toBeVisible();
});

test("General is current at /admin, and its link drops the tab segment", async () => {
  showAt("/admin");
  const nav = await screen.findByRole("navigation", {
    name: /admin sections/i,
  });
  const general = within(nav).getByRole("link", { name: "General" });
  expect(general).toHaveAttribute("aria-current", "page");
  expect(general).toHaveAttribute("href", "/admin");
  expect(within(nav).getByRole("link", { name: "Jobs" })).toHaveAttribute(
    "href",
    "/admin/jobs",
  );
  // Only one section is ever current.
  expect(
    within(nav)
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page"),
  ).toHaveLength(1);
});

test("the section in the URL is current and its panel is shown and named", async () => {
  showAt("/admin/jobs");
  const nav = await screen.findByRole("navigation", {
    name: /admin sections/i,
  });
  expect(within(nav).getByRole("link", { name: "Jobs" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(
    within(nav).getByRole("link", { name: "General" }),
  ).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("region", { name: "Jobs" })).toContainElement(
    await screen.findByRole("heading", { name: /scheduled jobs/i }),
  );
  await waitFor(() => expect(document.title).toMatch(/^Admin · Jobs/));
});

test("Backups has its own section, which the bell links to", async () => {
  showAt("/admin/backups");
  const nav = await screen.findByRole("navigation", {
    name: /admin sections/i,
  });
  const link = within(nav).getByRole("link", { name: "Backups" });
  expect(link).toHaveAttribute("aria-current", "page");
  expect(link).toHaveAttribute("href", "/admin/backups");
  expect(within(nav).getByRole("list", { name: "System" })).toContainElement(
    link,
  );
  expect(screen.getByRole("region", { name: "Backups" })).toContainElement(
    await screen.findByRole("heading", { name: "Latest backup" }),
  );
  await waitFor(() => expect(document.title).toMatch(/^Admin · Backups/));
});

// The bank's redirect lands on an admin URL carrying ?connected= / ?banking_error=;
// the extra search must not make every section look not-current.
test("search params on the URL don't unset the current section", async () => {
  showAt("/admin/jobs?connected=abc");
  const nav = await screen.findByRole("navigation", {
    name: /admin sections/i,
  });
  expect(within(nav).getByRole("link", { name: "Jobs" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("an unknown section falls back to General", async () => {
  showAt("/admin/nope");
  const nav = await screen.findByRole("navigation", {
    name: /admin sections/i,
  });
  expect(within(nav).getByRole("link", { name: "General" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("picking a section navigates to its URL and moves focus into its panel", async () => {
  const router = showAt("/admin/jobs");
  const user = userEvent.setup();
  const nav = await screen.findByRole("navigation", {
    name: /admin sections/i,
  });
  await user.click(within(nav).getByRole("link", { name: "Audit" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/admin/audit"),
  );
  const panel = screen.getByRole("region", { name: "Audit" });
  await waitFor(() => expect(panel).toHaveFocus());
  expect(within(nav).getByRole("link", { name: "Audit" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("focus is left alone on first render", async () => {
  showAt("/admin/jobs");
  await screen.findByRole("heading", { name: /scheduled jobs/i });
  expect(screen.getByRole("region", { name: "Jobs" })).not.toHaveFocus();
});

test("Monthly plan is a section of its own at /admin/plan", async () => {
  showAt("/admin/plan");
  const nav = await screen.findByRole("navigation", {
    name: /admin sections/i,
  });
  const link = within(nav).getByRole("link", { name: "Monthly plan" });
  expect(link).toHaveAttribute("aria-current", "page");
  expect(link).toHaveAttribute("href", "/admin/plan");
  expect(
    await screen.findByRole("group", { name: /broker/i }),
  ).toBeInTheDocument();
});
