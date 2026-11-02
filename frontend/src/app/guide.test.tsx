import { StrictMode, useLayoutEffect, type ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { ApiError } from "@/shared/api/errors";
import { ProviderErrorAlert } from "@/features/accounts/ProviderErrorAlert";
import { closeGuideOnSignOut } from "./guideSignOut";
import {
  GuidePanelHost,
  GuideProvider,
  GuideRouteSync,
  guideAllowedOn,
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
function Page({
  name,
  entry = true,
  children,
}: {
  name: string;
  entry?: boolean;
  children?: ReactNode;
}) {
  const guide = useGuide();
  return (
    <main id="content" tabIndex={-1}>
      <h1>{name}</h1>
      <p>
        state: {guide.open ? "open" : "closed"} {guide.guideId ?? "-"}{" "}
        {guide.stepId ?? "-"}
      </p>
      {entry && (
        <button
          type="button"
          data-guide-entry="enable-banking"
          onClick={() => guide.openGuide("enable-banking")}
        >
          Set up step by step
        </button>
      )}
      {entry && (
        <>
          <input aria-label="The key field" />
          <button
            type="button"
            onClick={() =>
              guide.closeGuide({
                then: () => {
                  const field = screen.getByLabelText("The key field");
                  field.scrollIntoView({ block: "center" });
                  field.focus({ preventScroll: true });
                },
              })
            }
          >
            Close and go to the field
          </button>
        </>
      )}
      {entry && (
        <button
          type="button"
          data-guide-entry="coingecko"
          onClick={() => guide.openGuide("coingecko")}
        >
          Set up CoinGecko
        </button>
      )}
      {children}
      {/* Routes of this test's own tree, not the app's registered one. */}
      <Link to={"/admin/accounts" as "/"}>Go to Accounts</Link>
      <Link to={"/admin/integrations" as "/"}>Go to Integrations</Link>
      <Link to="/">Go Home</Link>
    </main>
  );
}

/** Whether the panel was on screen in the first commit on Home (set by the shell's probe). */
let panelOnArrival: boolean | null = null;
function PanelProbe() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useLayoutEffect(() => {
    if (pathname === "/" && panelOnArrival === null)
      panelOnArrival = panel() !== null;
  }, [pathname]);
  return null;
}

/**
 * The app's own addresses: the guide belongs on Admin → Integrations and the setup wizard;
 * Accounts (with the provider error's way into the guide) and Home are elsewhere.
 */
function setup(path: string, { strict = false } = {}) {
  // As in the app, the panel sits in a shell that stays mounted while the pages change.
  const rootRoute = createRootRoute({
    component: () => (
      <GuideProvider>
        <GuideRouteSync />
        <div className="flex">
          <Outlet />
          <GuidePanelHost />
          <PanelProbe />
        </div>
      </GuideProvider>
    ),
  });
  const integrations = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/integrations",
    component: () => <Page name="Integrations" />,
  });
  const accounts = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/accounts",
    component: () => (
      <Page name="Accounts" entry={false}>
        <ProviderErrorAlert
          error={
            new ApiError(409, "provider-misconfigured", "Refused", "Refused.")
          }
        />
      </Page>
    ),
  });
  const home = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <Page name="Home" entry={false} />,
  });
  // The wizard: the guide's page too, here with no entry point of its own.
  const wizard = createRoute({
    getParentRoute: () => rootRoute,
    path: "/setup",
    component: () => <Page name="Setup" entry={false} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([integrations, accounts, home, wizard]),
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

const stored = () =>
  JSON.parse(sessionStorage.getItem("finpanel.guide.v1")!) as Record<
    string,
    unknown
  >;

const INTEGRATIONS = "/admin/integrations";

test("Integrations with a trailing slash is still the guide's page", () => {
  expect(guideAllowedOn("enable-banking", "/admin/integrations/")).toBe(true);
  expect(guideAllowedOn("enable-banking", "/admin/integrations")).toBe(true);
  expect(guideAllowedOn("enable-banking", "/admin/accounts")).toBe(false);
  expect(guideAllowedOn("enable-banking", "/")).toBe(false);
});

test("the short guides open only on their pages: the wizard hosts the price providers' only", () => {
  for (const id of ["kraken", "alpha-vantage", "coingecko", "brave"] as const) {
    expect(guideAllowedOn(id, INTEGRATIONS)).toBe(true);
    expect(guideAllowedOn(id, "/admin/accounts")).toBe(false);
    expect(guideAllowedOn(id, "/")).toBe(false);
  }
  expect(guideAllowedOn("alpha-vantage", "/setup")).toBe(true);
  expect(guideAllowedOn("coingecko", "/setup")).toBe(true);
  expect(guideAllowedOn("kraken", "/setup")).toBe(false);
  expect(guideAllowedOn("brave", "/setup")).toBe(false);
});

describe("docked", () => {
  beforeEach(() => viewport(true));

  test("opening another guide swaps the panel's contents: one panel, focus on its close, and back to that guide's button", async () => {
    const user = userEvent.setup();
    setup(INTEGRATIONS);
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();
    const second = screen.getByRole("button", { name: "Set up CoinGecko" });
    await user.click(second);
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    const coingecko = screen.getByRole("complementary", {
      name: "Set up CoinGecko",
    });
    expect(panel()).not.toBeInTheDocument();
    const close = within(coingecko).getByRole("button", {
      name: "Close the guide",
    });
    expect(close).toHaveFocus();
    await user.click(close);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(second).toHaveFocus();
  });

  test("the panel is already gone when the next page first renders", async () => {
    panelOnArrival = null;
    const { router } = setup(
      `${INTEGRATIONS}?guide=enable-banking&step=details`,
    );
    await screen.findByText("state: open enable-banking details");
    expect(panel()).toBeInTheDocument();
    act(() => {
      void router.navigate({ to: "/" });
    });
    await screen.findByRole("heading", { name: "Home" });
    expect(panelOnArrival).toBe(false);
  });

  test("?guide=enable-banking&step=details opens at that step and leaves the address clean", async () => {
    const { router } = setup(
      `${INTEGRATIONS}?guide=enable-banking&step=details&keep=1`,
    );
    expect(
      await screen.findByText("state: open enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).toBeInTheDocument();
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ keep: 1 }),
    );
  });

  test("an unknown guide in the address opens nothing and is removed", async () => {
    const { router } = setup(`${INTEGRATIONS}?guide=nope`);
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.getByText("state: closed - -")).toBeInTheDocument();
  });

  test("?guide= on a page the guide doesn't belong to opens nothing and is removed", async () => {
    const { router } = setup("/?guide=enable-banking&step=details");
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByText("state: closed - -")).toBeInTheDocument();
    expect(panel()).not.toBeInTheDocument();
  });

  test("going Home closes the panel, keeps its step and leaves the focus alone", async () => {
    const { router } = setup(
      `${INTEGRATIONS}?guide=enable-banking&step=details`,
    );
    await screen.findByText("state: open enable-banking details");
    // The panel took the focus as it opened; the person leaves from there (a link in the
    // guide, the browser's Back).
    expect(
      screen.getByRole("button", { name: "Close the guide" }),
    ).toHaveFocus();
    const focused = vi.spyOn(HTMLElement.prototype, "focus");
    act(() => {
      void router.navigate({ to: "/" });
    });
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(panel()).not.toBeInTheDocument());
    expect(
      screen.getByText("state: closed enable-banking details"),
    ).toBeInTheDocument();
    // Not to the entry point or a page's main content, as the close button would: where
    // focus goes on the new page is that page's business.
    const moved = focused.mock.contexts as HTMLElement[];
    expect(
      moved.filter(
        (el) => el.id === "content" || el.hasAttribute("data-guide-entry"),
      ),
    ).toEqual([]);
    expect(stored()).toMatchObject({
      open: false,
      stepId: "details",
      path: "/",
    });
  });

  test("the Home link closes the panel", async () => {
    const user = userEvent.setup();
    setup(INTEGRATIONS);
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Go Home" }));
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(panel()).not.toBeInTheDocument());
  });

  test("moving to another Admin tab closes the panel", async () => {
    const user = userEvent.setup();
    setup(INTEGRATIONS);
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Go to Accounts" }));
    expect(
      await screen.findByRole("heading", { name: "Accounts" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(panel()).not.toBeInTheDocument());
  });

  test("Back to another page closes the panel; Forward to Integrations doesn't reopen it", async () => {
    const user = userEvent.setup();
    const { router } = setup("/");
    await user.click(
      await screen.findByRole("link", { name: "Go to Integrations" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();

    act(() => router.history.back());
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(panel()).not.toBeInTheDocument());

    act(() => router.history.forward());
    expect(
      await screen.findByRole("heading", { name: "Integrations" }),
    ).toBeInTheDocument();
    // At whatever step the guide had reached (its first, once its code has loaded).
    expect(
      screen.getByText(/^state: closed enable-banking/),
    ).toBeInTheDocument();
    expect(panel()).not.toBeInTheDocument();
  });

  test("back on Integrations the panel stays closed until the entry is used, and opens again", async () => {
    const user = userEvent.setup();
    setup(`${INTEGRATIONS}?guide=enable-banking&step=details`);
    await screen.findByText("state: open enable-banking details");
    await user.click(screen.getByRole("link", { name: "Go Home" }));
    await screen.findByRole("heading", { name: "Home" });
    await user.click(screen.getByRole("link", { name: "Go to Integrations" }));
    expect(
      await screen.findByRole("heading", { name: "Integrations" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("state: closed enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();
  });

  test("the provider error on Accounts takes the person to Integrations, the guide open at its troubleshooting part", async () => {
    const user = userEvent.setup();
    const { router } = setup("/admin/accounts");
    await user.click(
      await screen.findByRole("button", { name: "Open the setup guide" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Integrations" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("state: open enable-banking troubleshoot"),
    ).toBeInTheDocument();
    expect(panel()).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(INTEGRATIONS);
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  test("the setup wizard is one of the guide's pages", async () => {
    setup("/setup?guide=enable-banking&step=details");
    expect(
      await screen.findByText("state: open enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).toBeInTheDocument();
  });

  test("closing returns focus to the card's entry button when the opener is gone", async () => {
    const user = userEvent.setup();
    setup(`${INTEGRATIONS}?guide=enable-banking`);
    await screen.findByText("state: open enable-banking -");
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(panel()).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Set up step by step" }),
    ).toHaveFocus();
    // Closing keeps the guide and its step for next time.
    expect(screen.getByText(/^state: closed enable-banking/)).toBeVisible();
  });

  test("closing on a page with no entry point puts focus on the page's main content", async () => {
    const user = userEvent.setup();
    setup("/setup?guide=enable-banking");
    await screen.findByText("state: open enable-banking -");
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
  });

  test("a reload on a page the guide doesn't belong to shows no panel, and forgets that it was open", async () => {
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: "details",
        path: INTEGRATIONS,
      }),
    );
    setup("/");
    expect(
      await screen.findByText("state: closed enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).not.toBeInTheDocument();
    await waitFor(() =>
      expect(stored()).toMatchObject({ open: false, path: "/" }),
    );
  });

  test("signing out closes the guide and keeps its step", async () => {
    setup(`${INTEGRATIONS}?guide=enable-banking&step=details`);
    await screen.findByText("state: open enable-banking details");
    act(() => closeGuideOnSignOut());
    expect(
      await screen.findByText("state: closed enable-banking details"),
    ).toBeInTheDocument();
    expect(panel()).not.toBeInTheDocument();
    expect(stored()).toMatchObject({ open: false, stepId: "details" });
  });

  test("the open state survives a reload on Integrations", async () => {
    const first = setup(`${INTEGRATIONS}?guide=enable-banking&step=details`);
    await screen.findByText("state: open enable-banking details");
    first.unmount();

    setup(INTEGRATIONS);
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
    setup(INTEGRATIONS);
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    expect(panel()).toBeInTheDocument();
  });

  test("opening an open guide moves focus into it instead", async () => {
    const user = userEvent.setup();
    setup(INTEGRATIONS);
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

/**
 * A page that scrolls: the window's scroll as jsdom lacks it, and a log of every scroll
 * (the window's, and an element brought into view, by its name) in the order they happen.
 */
function scrollable() {
  let y = 0;
  const log: string[] = [];
  const own = Object.getOwnPropertyDescriptor(window, "scrollY");
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => y,
  });
  vi.spyOn(window, "scrollTo").mockImplementation(((
    a?: ScrollToOptions | number,
    b?: number,
  ) => {
    y = typeof a === "object" ? (a.top ?? y) : (b ?? y);
    log.push(`scrollTo ${y}`);
  }) as typeof window.scrollTo);
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    log.push(
      `intoView ${this.getAttribute("aria-label") ?? this.textContent ?? ""}`.trim(),
    );
  });
  return {
    y: () => y,
    /** The person scrolls there. */
    scroll: (to: number) => {
      y = to;
    },
    log,
    restore: () => {
      if (own) Object.defineProperty(window, "scrollY", own);
    },
  };
}

describe("as a sheet", () => {
  beforeEach(() => viewport(false));

  describe("the page under it stays where it was", () => {
    let page: ReturnType<typeof scrollable>;
    beforeEach(() => {
      page = scrollable();
    });
    afterEach(() => page.restore());

    /** Opens the sheet from the page's entry, once its history entry is in. */
    async function openSheet() {
      const user = userEvent.setup();
      const view = setup(INTEGRATIONS);
      const entry = await screen.findByRole("button", {
        name: "Set up step by step",
      });
      // Down the page, where the card is.
      page.scroll(1800);
      page.log.length = 0;
      await user.click(entry);
      await waitFor(() => expect(sheetMark(view.router)).toBe(true));
      return { user, ...view };
    }

    test("closing it with × brings the page back, then its button into view, focused", async () => {
      const { user, router } = await openSheet();
      // The router scrolled to the top as the sheet's entry came in; the page went back.
      expect(page.log).toContain("scrollTo 0");
      expect(page.y()).toBe(1800);
      page.log.length = 0;

      await user.click(screen.getByRole("button", { name: "Close the guide" }));
      await waitFor(() =>
        expect(router.state.location.state.__TSR_index).toBe(0),
      );
      await waitFor(() =>
        expect(page.log.at(-1)).toBe("intoView Set up step by step"),
      );
      expect(page.y()).toBe(1800);
      expect(
        screen.getByRole("button", { name: "Set up step by step" }),
      ).toHaveFocus();
      // Taking the entry away scrolled to the top again, before the page went back.
      expect(page.log.indexOf("scrollTo 0")).toBeGreaterThanOrEqual(0);
      expect(page.log.lastIndexOf("scrollTo 1800")).toBeGreaterThan(
        page.log.lastIndexOf("scrollTo 0"),
      );
    });

    test("a close that goes to a field lands there last, once the entry is gone", async () => {
      const { user, router } = await openSheet();
      page.log.length = 0;
      await user.click(
        screen.getByRole("button", { name: "Close and go to the field" }),
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByLabelText("The key field")).toHaveFocus(),
      );
      expect(router.state.location.state.__TSR_index).toBe(0);
      expect(page.log.at(-1)).toBe("intoView The key field");
      expect(page.log.lastIndexOf("scrollTo 0")).toBeLessThan(
        page.log.lastIndexOf("intoView The key field"),
      );
    });

    test("Back closes it with the page where it was, and focus on its button", async () => {
      const { router } = await openSheet();
      act(() => router.history.back());
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Set up step by step" }),
        ).toHaveFocus(),
      );
      expect(page.y()).toBe(1800);
    });
  });

  test("the browser's Back closes the sheet and stays on the page", async () => {
    const user = userEvent.setup();
    const { router } = setup(INTEGRATIONS);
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
    expect(router.state.location.pathname).toBe(INTEGRATIONS);
  });

  test("closing the sheet takes its history entry away again", async () => {
    const user = userEvent.setup();
    const { router } = setup(INTEGRATIONS);
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    await waitFor(() => expect(router.history.length).toBe(2));
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(router.state.location.state.__TSR_index).toBe(0),
    );
    expect(router.state.location.pathname).toBe(INTEGRATIONS);
  });

  test("under StrictMode, a sheet mounted open (a reload) adds one history entry, not two", async () => {
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: null,
        path: INTEGRATIONS,
      }),
    );
    const { router } = setup(INTEGRATIONS, { strict: true });
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    expect(router.history.length).toBe(2);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  test("a reload on a page the guide doesn't belong to shows no sheet", async () => {
    sessionStorage.setItem(
      "finpanel.guide.v1",
      JSON.stringify({
        open: true,
        guideId: "enable-banking",
        stepId: "details",
        path: INTEGRATIONS,
      }),
    );
    setup("/admin/accounts");
    expect(
      await screen.findByText("state: closed enable-banking details"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(stored()).toMatchObject({ open: false, path: "/admin/accounts" }),
    );
  });

  test("a link followed inside the sheet closes it, keeping its step", async () => {
    const { router } = setup(
      `${INTEGRATIONS}?guide=enable-banking&step=connect`,
    );
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    // Step 9's "Go to Accounts".
    act(() => {
      void router.navigate({ to: "/admin/accounts" as "/" });
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/admin/accounts"),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(
      screen.getByText("state: closed enable-banking connect"),
    ).toBeInTheDocument();
    expect(stored()).toMatchObject({ open: false, path: "/admin/accounts" });
  });

  test("going Home closes the sheet", async () => {
    const user = userEvent.setup();
    const { router } = setup(INTEGRATIONS);
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    act(() => {
      void router.navigate({ to: "/" });
    });
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  test("after leaving and coming back, a reopened sheet still closes on Back", async () => {
    const user = userEvent.setup();
    const { router } = setup(INTEGRATIONS);
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    act(() => {
      void router.navigate({ to: "/admin/accounts" as "/" });
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    act(() => {
      void router.navigate({ to: INTEGRATIONS as "/" });
    });
    await user.click(
      await screen.findByRole("button", { name: "Set up step by step" }),
    );
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    act(() => router.history.back());
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(router.state.location.pathname).toBe(INTEGRATIONS);
  });

  test("the provider error on Accounts opens the sheet on Integrations, and Back closes it there", async () => {
    const user = userEvent.setup();
    const { router } = setup("/admin/accounts");
    await user.click(
      await screen.findByRole("button", { name: "Open the setup guide" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Set up Enable Banking" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(INTEGRATIONS);
    await waitFor(() => expect(sheetMark(router)).toBe(true));
    act(() => router.history.back());
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(router.state.location.pathname).toBe(INTEGRATIONS);
    expect(
      screen.getByText("state: closed enable-banking troubleshoot"),
    ).toBeInTheDocument();
  });
});
