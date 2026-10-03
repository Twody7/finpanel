import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from "@tanstack/react-router";
import { LoginPage } from "@/features/auth/LoginPage";
import { SetupWizard } from "@/features/setup/SetupWizard";
import { HomePage } from "@/features/home/HomePage";
import { ComingSoon } from "@/features/placeholder/ComingSoon";
import { AdminPage } from "@/features/admin/AdminPage";
import { ExpensesPage } from "@/features/expenses/ExpensesPage";
import { validateExpensesSearch } from "@/features/expenses/search";
import { Layout } from "./Layout";
import { AuthGuard } from "./AuthGuard";
import { NotFoundPage, RouteErrorPage } from "./ErrorPages";

const rootRoute = createRootRoute({ component: () => <Outlet /> });

function protectedRoute<T extends string>(
  path: T,
  Component: () => JSX.Element,
  options?: {
    validateSearch?: (search: Record<string, unknown>) => unknown;
  },
) {
  return createRoute({
    getParentRoute: () => rootRoute,
    path,
    validateSearch: options?.validateSearch,
    component: () => (
      <Layout>
        <AuthGuard pathname={path}>
          <Component />
        </AuthGuard>
      </Layout>
    ),
  });
}

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});
// Reachable without a session so a fresh install can complete bootstrap; Task 12 adds the
// needs_bootstrap-aware logic that decides whether to require auth here.
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupWizard,
});

const homeRoute = protectedRoute("/", HomePage);
const expensesRoute = protectedRoute("/expenses/{-$tab}", ExpensesPage, {
  validateSearch: validateExpensesSearch,
});
const transfersRoute = protectedRoute("/transfers", ComingSoon);
const investmentsRoute = protectedRoute("/investments", ComingSoon);
// The bank sends the browser back here after a connection attempt via a full page load,
// carrying ?connected= or ?banking_error=. useReturnFromBank reads these once and strips
// them with a replacing navigation, so they must survive typed search validation.
const adminRoute = protectedRoute("/admin/{-$tab}", AdminPage, {
  validateSearch: (search: Record<string, unknown>) => ({
    connected:
      typeof search.connected === "string" ? search.connected : undefined,
    banking_error:
      typeof search.banking_error === "string"
        ? search.banking_error
        : undefined,
  }),
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  setupRoute,
  homeRoute,
  expensesRoute,
  transfersRoute,
  investmentsRoute,
  adminRoute,
]);

// Both render inside Layout when the failing route is a protected one, so the user keeps
// the nav; an unmatched URL or a throw in Layout itself still gets a page with a way out.
export const router = createRouter({
  routeTree,
  defaultErrorComponent: RouteErrorPage,
  defaultNotFoundComponent: NotFoundPage,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
