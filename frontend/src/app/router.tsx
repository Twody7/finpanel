import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { lazy, Suspense, type ComponentType } from "react";
import { LoginPage } from "@/features/auth/LoginPage";
import { FinishSignInGate } from "@/features/auth/FinishSignInGate";
import { validateExpensesSearch } from "@/features/expenses/search";
import { validatePlanSearch } from "@/features/plan/search";
import { validateRestartingSearch } from "@/features/restart/search";
import { validateUtilitiesSearch } from "@/features/utilities/search";
import { validateTrackersSearch } from "@/features/trackers/search";
import { Delayed } from "@/shared/ui/Delayed";
import { Skeleton } from "@/shared/ui/Skeleton";
import { PAGE } from "@/shared/ui/PageHeader";
import { SyncTrackingProvider } from "@/features/accounts/SyncTrackingProvider";
import { Layout } from "./Layout";
import { AuthGuard } from "./AuthGuard";
import { SessionGate } from "./SessionUnavailable";
import { NotFoundPage, RouteErrorPage } from "./ErrorPages";
import { GuideProvider, GuideRouteSync } from "./guide";
import { TourProvider } from "./tours/TourProvider";

// Pages load on demand, so the first visit fetches the shell and the page it asked for, not
// all of them. The setup wizard and Admin carry the password-strength dictionaries, which
// are most of the old single bundle's weight.
const named = <K extends string>(
  load: () => Promise<Record<K, ComponentType>>,
  name: K,
) => lazy(() => load().then((m) => ({ default: m[name] })));
const HomePage = named(() => import("@/features/home/HomePage"), "HomePage");
const ExpensesPage = named(
  () => import("@/features/expenses/ExpensesPage"),
  "ExpensesPage",
);
const PlanPage = named(() => import("@/features/plan/PlanPage"), "PlanPage");
const InvestmentsPage = named(
  () => import("@/features/investments/InvestmentsPage"),
  "InvestmentsPage",
);
const NetWorthPage = named(
  () => import("@/features/networth/NetWorthPage"),
  "NetWorthPage",
);
const UtilitiesPage = named(
  () => import("@/features/utilities/UtilitiesPage"),
  "UtilitiesPage",
);
const ChildrenPage = named(
  () => import("@/features/children/ChildrenPage"),
  "ChildrenPage",
);
const TrackersPage = named(
  () => import("@/features/trackers/TrackersPage"),
  "TrackersPage",
);
const AdminPage = named(
  () => import("@/features/admin/AdminPage"),
  "AdminPage",
);
const RestartingPage = named(
  () => import("@/features/restart/RestartingPage"),
  "RestartingPage",
);
const SetupWizard = named(
  () => import("@/features/setup/SetupWizard"),
  "SetupWizard",
);

/** What a page shows while its code downloads: nothing for a fast load, its outline for a slow one. */
function PageLoading() {
  return (
    <Delayed ms={300}>
      <div role="status" aria-busy="true" className={PAGE}>
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-28 rounded-lg" />
        <Skeleton className="h-64 rounded-lg" />
      </div>
    </Delayed>
  );
}

// The guide panel's state sits above every shell (the app's and the setup wizard's), and
// GuideRouteSync closes the panel when the person leaves the guide's own pages.
const rootRoute = createRootRoute({
  component: () => (
    <GuideProvider>
      <GuideRouteSync />
      <Outlet />
    </GuideProvider>
  ),
});

// One shell for every signed-in page, mounted once: navigating swaps only the page inside
// it. When each route rendered its own <Layout>, every click on the sidebar tore the shell
// down and rebuilt it collapsed, under a pointer that was still hovering it. Bank syncs are
// followed here too, above the pages, so Home and Accounts share them. While the session
// can't be read, SessionGate shows why on a page of its own instead of the shell. The guided
// tours sit inside it too, under the guide panel's state, so they run only once signed in and
// past the first sign-in's screens, never on the setup wizard or sign-in.
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: () => (
    <SessionGate>
      <SyncTrackingProvider>
        <TourProvider>
          <Layout>
            <Outlet />
          </Layout>
        </TourProvider>
      </SyncTrackingProvider>
    </SessionGate>
  ),
});

function protectedRoute<T extends string>(
  path: T,
  Component: ComponentType,
  options?: {
    validateSearch?: (search: Record<string, unknown>) => unknown;
  },
) {
  return createRoute({
    getParentRoute: () => appRoute,
    path,
    validateSearch: options?.validateSearch,
    component: () => (
      <AuthGuard pathname={path}>
        <Suspense fallback={<PageLoading />}>
          <Component />
        </Suspense>
      </AuthGuard>
    ),
  });
}

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  // The restarting page lands here with ?restored=1. A number, so the URL reads that way: the
  // router quotes a string that looks like JSON. A typed "1" is taken too.
  // A first sign-in that ran past its 7 days lands here with ?expired=1.
  // Both optional, so a link names only the one it means.
  validateSearch: (
    search: Record<string, unknown>,
  ): { restored?: 1; expired?: 1 } => ({
    restored:
      search.restored === 1 || search.restored === "1"
        ? (1 as const)
        : undefined,
    expired:
      search.expired === 1 || search.expired === "1" ? (1 as const) : undefined,
  }),
  component: function LoginRoute() {
    const { restored, expired } = loginRoute.useSearch();
    return <LoginPage restored={restored === 1} expired={expired === 1} />;
  },
});
// Reachable without a session so a fresh install can complete bootstrap; Task 12 adds the
// needs_bootstrap-aware logic that decides whether to require auth here.
// Once setup is completed, a session that hasn't finished signing in gets the first sign-in's
// screens here too; before that, the wizard's Account step sets up 2FA itself (a temporary
// password always gets the first sign-in's screens).
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: () => (
    <FinishSignInGate inSetup>
      <Suspense fallback={<PageLoading />}>
        <SetupWizard />
      </Suspense>
    </FinishSignInGate>
  ),
});

// Public: after a restore the old session is gone, and the api may be down while it restarts.
const restartingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/restarting",
  validateSearch: validateRestartingSearch,
  component: () => (
    <Suspense fallback={<PageLoading />}>
      <RestartingPage />
    </Suspense>
  ),
});

const homeRoute = protectedRoute("/", HomePage);
const expensesRoute = protectedRoute("/expenses/{-$tab}", ExpensesPage, {
  validateSearch: validateExpensesSearch,
});
const planRoute = protectedRoute("/plan", PlanPage, {
  validateSearch: validatePlanSearch,
});
// The page was "Transfers" before it became the Monthly plan: keep old bookmarks working.
const transfersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/transfers",
  beforeLoad: () => {
    throw redirect({ to: "/plan" });
  },
});
const investmentsRoute = protectedRoute("/investments", InvestmentsPage);
const netWorthRoute = protectedRoute("/net-worth", NetWorthPage);
// Its tab is a utility's category id; `year` and the summary's `month` ride in the search.
const utilitiesRoute = protectedRoute("/utilities/{-$tab}", UtilitiesPage, {
  validateSearch: validateUtilitiesSearch,
});
// Its tab is a child's id; the page shows its own notice while Children's savings is off.
const childrenRoute = protectedRoute("/children/{-$tab}", ChildrenPage);
// Its tab is a tracker's id; its `period` and the entries' `category` ride in the search.
const trackersRoute = protectedRoute("/trackers/{-$tab}", TrackersPage, {
  validateSearch: validateTrackersSearch,
});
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
    // An account whose settings the Accounts tab opens (Admin → Monthly plan links to it).
    account: typeof search.account === "string" ? search.account : undefined,
    // A category the Categories tab selects and whose unit it focuses (Utilities links here).
    category: typeof search.category === "string" ? search.category : undefined,
    // A Kraken account whose key the Integrations tab asks for (a notification, Investments,
    // the Accounts tab's alert).
    replaceKey:
      typeof search.replaceKey === "string" ? search.replaceKey : undefined,
    // The Integrations tab's form for a new Kraken key (the empty Investments page).
    kraken: search.kraken === "connect" ? ("connect" as const) : undefined,
    // A tracker the Trackers tab opens (a tracker page's ⚙ and its empty states).
    tracker: typeof search.tracker === "string" ? search.tracker : undefined,
  }),
});

export const routeTree = rootRoute.addChildren([
  loginRoute,
  setupRoute,
  restartingRoute,
  appRoute.addChildren([
    homeRoute,
    expensesRoute,
    planRoute,
    transfersRoute,
    investmentsRoute,
    netWorthRoute,
    utilitiesRoute,
    childrenRoute,
    trackersRoute,
    adminRoute,
  ]),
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
