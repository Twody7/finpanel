import { render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { Layout } from "./Layout";

test("the section link is current on one of its pages", async () => {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Layout>
          <p>content</p>
        </Layout>
      </TestProviders>
    ),
  });
  const expenses = createRoute({
    getParentRoute: () => rootRoute,
    path: "/expenses/{-$tab}",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([expenses]),
    history: createMemoryHistory({ initialEntries: ["/expenses/rules"] }),
  });
  render(<RouterProvider router={router} />);
  const link = await screen.findByRole("link", { name: "Expenses" });
  expect(link).toHaveAttribute("aria-current", "page");
  await waitFor(() => expect(document.title).toMatch(/^Expenses/));
});

function showAt(path: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Layout>
          <p>content</p>
        </Layout>
      </TestProviders>
    ),
  });
  const expenses = createRoute({
    getParentRoute: () => rootRoute,
    path: "/expenses/{-$tab}",
  });
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([expenses, admin]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
}

test.each(["/expenses/import", "/admin/accounts"])(
  "the nav links do not inherit the current tab on %s",
  async (path) => {
    showAt(path);
    const expenses = await screen.findByRole("link", { name: "Expenses" });
    expect(expenses).toHaveAttribute("href", "/expenses");
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute(
      "href",
      "/admin",
    );
  },
);

test("the section link stays active on one of its tabs", async () => {
  showAt("/expenses/import");
  const link = await screen.findByRole("link", { name: "Expenses" });
  expect(link).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Admin" })).not.toHaveAttribute(
    "aria-current",
  );
});
