import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { closeGuideOnSignOut } from "./guideSignOut";
import {
  GuidePanelHost,
  GuideProvider,
  GuideRouteSync,
  useGuide,
} from "./guide";

const realMatchMedia = window.matchMedia;

function viewport(wide: boolean) {
  window.matchMedia = (query: string) =>
    ({
      matches: /min-width: ?1024px/.test(query) ? wide : true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

afterEach(() => {
  window.matchMedia = realMatchMedia;
  vi.restoreAllMocks();
});

/** What a page shows of the guide's state, and the card's entry button (unless `entry` is false). */
function Page({ name, entry = true }: { name: string; entry?: boolean }) {
  const guide = useGuide();
  return (
    <div className="flex">
      <main id="content" tabIndex={-1}>
        <h1>{name}</h1>
        <p>
          state: {guide.open ? "open" : "closed"} {guide.guideId ?? "-"}{" "}
          {guide.stepId ?? "-"}
        </p>
        <button
          type="button"
          {...(entry && { "data-guide-entry": "enable-banking" })}
          onClick={() => guide.openGuide("enable-banking")}
        >
          Set up step by step
        </button>
        {/* A route of this test's own tree, not the app's registered one. */}
        <Link to={"/b" as "/"}>Go to Accounts</Link>
      </main>
      <GuidePanelHost />
    </div>
  );
}

function setup(path: string, { strict = false } = {}) {
  const rootRoute = createRootRoute({
    component: () => (
      <GuideProvider>
        <GuideRouteSync />
        <Outlet />
      </GuideProvider>
    ),
  });
  const a = createRoute({
    getParentRoute: () => rootRoute,
    path: "/a",
    component: () => <Page name="Integrations" />,
  });
  const b = createRoute({
    getParentRoute: () => rootRoute,
    path: "/b",
    component: () => <Page name="Accounts" />,
  });
  // A page the guide can be open on with no entry point of its own (Accounts' provider error).
  const c = createRoute({
    getParentRoute: () => rootRoute,
    path: "/c",
    component: () => <Page name="Expenses" entry={false} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([a, b, c]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const tree = (
    <TestProviders>
      <RouterProvider router={router} />
    </TestProviders>
  );
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return { router, ...view };
}

/** Whether the current history entry is the one the sheet added. */
const sheetMark = (router: { state: { location: { state: object } } }) =>
  (router.state.location.state as { guideSheet?: boolean }).guideSheet;

const panel = () =>
  screen.queryByRole("complementary", { name: "Set up Enable Banking" });

describe("docked", () => {
  beforeEach(() => viewport(true));

  test("?guide=enable-banking&step=details opens at that step and leaves the address clean", async () => {
    const { router } = setup("/a?guide=enable-banking&step=details&keep=1");
    expect(
      await screen.findByText("state: open enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).toBeInTheDocument();
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ keep: 1 }),
    );
  });

  test("an unknown guide in the address opens nothing and is removed", async () => {
    const { router } = setup("/a?guide=nope");
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.getByText("state: closed - -")).toBeInTheDocument();
  });

  test("the panel stays open on the next page", async () => {
    const user = userEvent.setup();
    setup("/a");
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Go to Accounts" }));
    expect(
      await screen.findByRole("heading", { name: "Accounts" }),
    ).toBeInTheDocument();
    expect(panel()).toBeInTheDocument();
  });

  test("closing returns focus to the card's entry button when the opener is gone", async () => {
    const user = userEvent.setup();
    setup("/a?guide=enable-banking");
    await screen.findByText("state: open enable-banking -");
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(panel()).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Set up step by step" }),
    ).toHaveFocus();
    // Closing keeps the guide and its step for next time.
    expect(screen.getByText("state: closed enable-banking -")).toBeVisible();
  });

  test("closing on a page with no entry point puts focus on the page's main content", async () => {
    const user = userEvent.setup();
    setup("/c?guide=enable-banking");
    await screen.findByText("state: open enable-banking -");
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
  });

  test("an open guide stored on another page comes back docked there too", async () => {
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: "details",
        path: "/a",
      }),
    );
    setup("/c");
    expect(
      await screen.findByText("state: open enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).toBeInTheDocument();
  });

  test("signing out closes the guide and keeps its step", async () => {
    setup("/a?guide=enable-banking&step=details");
    await screen.findByText("state: open enable-banking details");
    act(() => closeGuideOnSignOut());
    expect(
      await screen.findByText("state: closed enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).not.toBeInTheDocument();
    expect(
      JSON.parse(sessionStorage.getItem("finpanel.guide.v1")!),
    ).toMatchObject({ open: false, stepId: "details" });
  });

  test("the open state survives a remount through sessionStorage", async () => {
    const first = setup("/a?guide=enable-banking&step=details");
    await screen.findByText("state: open enable-banking details");
    first.unmount();

    setup("/a");
    expect(
      await screen.findByText("state: open enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).toBeInTheDocument();
  });

  test("a throwing sessionStorage still renders, and the guide still opens", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const user = userEvent.setup();
    setup("/a");
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();
  });

  test("opening an open guide moves focus into it instead", async () => {
    const user = userEvent.setup();
    setup("/a");
    const entry = await screen.findByRole("button", {
      name: "Set up step by step",
    });
    await user.click(entry);
    entry.focus();
    await user.click(entry);
    expect(
      screen.getByRole("button", { name: "Close the guide" }),
    ).toHaveFocus();
  });
});

describe("as a sheet", () => {
  beforeEach(() => viewport(false));

  test("the browser's Back closes the sheet and stays on the page", async () => {
    const user = userEvent.setup();
    const { router } = setup("/a");
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Set up Enable Banking" }),
    ).toBeInTheDocument();
    // Opening the sheet adds a history entry for Back to take away.
    await waitFor(() => expect(router.history.length).toBe(2));

    act(() => router.history.back());
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(router.state.location.pathname).toBe("/a");
  });

  test("closing the sheet takes its history entry away again", async () => {
    const user = userEvent.setup();
    const { router } = setup("/a");
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    await waitFor(() => expect(router.history.length).toBe(2));
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(router.state.location.state.__TSR_index).toBe(0),
    );
    expect(router.state.location.pathname).toBe("/a");
  });

  test("under StrictMode, a sheet mounted open (a reload) adds one history entry, not two", async () => {
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: null,
        path: "/a",
      }),
    );
    const { router } = setup("/a", { strict: true });
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    expect(router.history.length).toBe(2);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  test("an open sheet stored on another page comes back closed, at its step", async () => {
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: "details",
        path: "/a",
      }),
    );
    setup("/c");
    expect(
      await screen.findByText("state: closed enable-banking details"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("the page the sheet is open on is stored with it, and follows a link", async () => {
    const user = userEvent.setup();
    const { router } = setup("/a");
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    act(() => {
      void router.navigate({ to: "/b" as "/" });
    });
    await waitFor(() =>
      expect(
        JSON.parse(sessionStorage.getItem("finpanel.guide.v1")!),
      ).toMatchObject({ open: true, path: "/b" }),
    );
  });

  test("after a link followed inside it and a close, a reopened sheet still closes on Back", async () => {
    const user = userEvent.setup();
    const { router } = setup("/a");
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    // Step 9's "Go to Accounts": the sheet stays open on the next page.
    act(() => {
      void router.navigate({ to: "/b" as "/" });
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/b"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Set up step by step" }),
    );
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    act(() => router.history.back());
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(router.state.location.pathname).toBe("/b");
  });
});
