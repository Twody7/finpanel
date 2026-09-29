import { render, screen } from "@testing-library/react";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { AdminPage } from "./AdminPage";

// On a wide screen every field, button and table used to stretch the whole way across because
// nothing in the admin shell capped its width. AdminPage's own <section> is the fix; it must
// stay left-aligned (no `mx-auto`) so the content doesn't drift away from the sidebar and the
// header's hard-right logout button.
function show() {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <AdminPage />
      </TestProviders>
    ),
  });
  const router = createRouter({ routeTree: rootRoute });
  render(<RouterProvider router={router} />);
}

test("the admin page section is capped and left-aligned, not centred", async () => {
  show();
  const heading = await screen.findByRole("heading", { name: /admin/i });
  const section = heading.closest("section")!;
  expect(section).toHaveClass("w-full", "max-w-7xl");
  expect(section).not.toHaveClass("mx-auto");
});
