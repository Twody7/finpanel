import { useEffect, useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, useQuery } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import i18n from "@/shared/i18n";
import { useGuide } from "@/app/guide";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { useMediaQuery } from "@/shared/useMediaQuery";
import { resetPendingTours, useSetToursOff } from "./api";
import { usePageTour } from "./pageTour";
import { TOURS, registerTour } from "./registry";
import { ShowMeAround } from "./ShowMeAround";
import { TourProvider } from "./TourProvider";
import { useTour } from "./TourContext";
import type { TourStep } from "./types";

// jsdom lays nothing out, so every element has no box. The engine treats an element without a
// layout box as missing (a control hidden by CSS at this width): here, an element has a box
// unless it or an ancestor is display:none, or it is marked desktop-only on a phone.
let wide = true;
const widthListeners = new Set<() => void>();
/** Crosses the 768px breakpoint, as resizing the window would. */
function setWide(value: boolean) {
  wide = value;
  act(() => widthListeners.forEach((l) => l()));
}
const hasBox = (el: Element) => {
  for (let e: Element | null = el; e; e = e.parentElement)
    if (
      getComputedStyle(e).display === "none" ||
      (!wide && e.hasAttribute("data-desktop-only"))
    )
      return false;
  return true;
};
const realRects = Element.prototype.getClientRects;
const realBox = Element.prototype.getBoundingClientRect;
const realMatchMedia = window.matchMedia;
beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return (
      hasBox(this)
        ? {
            top: 100,
            left: 100,
            width: 120,
            height: 32,
            bottom: 132,
            right: 220,
          }
        : { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 }
    ) as DOMRect;
  };
  Element.prototype.getClientRects = function (this: Element) {
    return (hasBox(this)
      ? [this.getBoundingClientRect()]
      : []) as unknown as DOMRectList;
  };
  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return /min-width/.test(query) ? wide : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, l: () => void) => widthListeners.add(l),
      removeEventListener: (_: string, l: () => void) =>
        widthListeners.delete(l),
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
  i18n.addResourceBundle(
    "en",
    "translation",
    {
      tours: {
        expenses: {
          name: "Test tour",
          intro: { title: "Intro title", body: "Intro body" },
          one: { title: "One title", body: "One body" },
          go: { title: "Go title", body: "Go body", action: "Open B" },
          two: { title: "Two title", body: "Two body" },
        },
        plan: {
          name: "Missing tour",
          intro: { title: "M intro", body: "M body" },
          here: { title: "Here title", body: "Here body" },
          never: { title: "Never title", body: "Never body" },
          last: { title: "Last title", body: "Last body" },
        },
        accounts: {
          name: "K tour",
          intro: { title: "K intro", body: "K body" },
          kone: { title: "K one", body: "K one body" },
        },
        admin: {
          name: "Routed tour",
          intro: { title: "R intro", body: "R body" },
          ra: { title: "RA", body: "RA body" },
        },
        investments: {
          name: "Empty tour",
          intro: { title: "E intro", body: "E body" },
          x: { title: "X", body: "X body" },
        },
        utilities: {
          name: "Width tour",
          intro: { title: "W intro", body: "W body" },
          rail: { title: "Rail title", body: "Rail body" },
          phone: { title: "Phone title", body: "Phone body" },
          wlast: { title: "W last", body: "W last body" },
        },
        children: {
          name: "Drawer tour",
          intro: { title: "D intro", body: "D body" },
          first: { title: "D first", body: "D first body" },
          menu: {
            title: "Menu title",
            body: "Menu body",
            action: "Open the menu",
          },
          entry: { title: "Entry title", body: "Entry body" },
          unlisted: { title: "Unlisted title", body: "Unlisted body" },
          entry2: { title: "Entry two title", body: "Entry two body" },
        },
        trackers: {
          name: "Guide tour",
          intro: { title: "G intro", body: "G body" },
          gone: { title: "G one", body: "G one body" },
        },
        networth: {
          name: "Hidden tour",
          intro: { title: "H intro", body: "H body" },
          here: { title: "H here", body: "H here body" },
          hidden: { title: "Hidden title", body: "Hidden body" },
          last: { title: "H last", body: "H last body" },
        },
      },
    },
    true,
    true,
  );
});
afterAll(() => {
  Element.prototype.getClientRects = realRects;
  Element.prototype.getBoundingClientRect = realBox;
  window.matchMedia = realMatchMedia;
});

const intro: TourStep = { id: "intro", target: null, kind: "centred" };

beforeEach(() => {
  resetPendingTours();
  registerTour({
    id: "expenses",
    icon: null,
    opening: true,
    matches: (p) => p === "/a" || p === "/b",
    steps: [
      intro,
      { id: "one", target: "t.one", kind: "look", route: "/a" },
      { id: "go", target: "t.go", kind: "click", route: "/a", to: "/b" },
      { id: "two", target: "t.two", kind: "look", route: "/b" },
    ],
  });
  registerTour({
    id: "plan",
    icon: null,
    opening: true,
    matches: (p) => p === "/m" || p === "/m2",
    steps: [
      intro,
      { id: "here", target: "t.here", kind: "look", route: "/m" },
      {
        id: "never",
        target: "t.never",
        kind: "look",
        route: "/m2",
        optional: true,
      },
      { id: "last", target: "t.m2last", kind: "look", route: "/m2" },
    ],
  });
  registerTour({
    id: "networth",
    icon: null,
    opening: true,
    matches: (p) => p === "/h",
    steps: [
      intro,
      { id: "here", target: "t.here", kind: "look" },
      { id: "hidden", target: "t.hidden", kind: "look" },
      {
        id: "last",
        target: "t.last",
        kind: "look",
        titleFromTarget: true,
        extra: { to: "/k", labelKey: "tours.welcome.goToAccounts" },
      },
    ],
  });
  registerTour({
    id: "accounts",
    icon: null,
    opening: true,
    matches: (p) => p === "/k",
    steps: [intro, { id: "kone", target: "t.k", kind: "look" }],
  });
  registerTour({
    id: "investments",
    icon: null,
    opening: true,
    matches: (p) => p === "/e",
    steps: [intro, { id: "x", target: "t.absent", kind: "look" }],
  });
  registerTour({
    id: "admin",
    icon: null,
    opening: true,
    matches: (p) => p === "/r",
    steps: [
      intro,
      { id: "ra", target: "t.ra-absent", kind: "look", route: "/r" },
    ],
  });
  registerTour({
    id: "utilities",
    icon: null,
    opening: true,
    matches: (p) => p === "/w",
    steps: [
      intro,
      { id: "rail", target: "t.rail", kind: "look" },
      { id: "phone", target: "t.phone", kind: "look", device: "phone" },
      { id: "wlast", target: "t.wlast", kind: "look" },
    ],
  });
  registerTour({
    id: "children",
    icon: null,
    opening: true,
    matches: (p) => p === "/p",
    steps: [
      intro,
      { id: "first", target: "t.pfirst", kind: "look" },
      { id: "menu", target: "t.menu", kind: "click" },
      { id: "entry", target: "t.entry", kind: "look" },
      // A drawer entry for a page the drawer doesn't list: never in the page.
      {
        id: "unlisted",
        target: "t.unlisted",
        kind: "look",
        optional: true,
      },
      { id: "entry2", target: "t.entry2", kind: "look" },
    ],
  });
  registerTour({
    id: "trackers",
    icon: null,
    opening: true,
    matches: (p) => p === "/g",
    steps: [intro, { id: "gone", target: "t.g", kind: "look" }],
  });
});
afterEach(() => {
  TOURS.clear();
  vi.useRealTimers();
  wide = true;
  slotAlways = false;
  drawerOpens.length = 0;
});

/** How many times the tour called the registered drawer's `open()`. */
const drawerOpens: number[] = [];

/** A page with a phone-drawer stand-in: Menu opens it, and it registers with the tour. */
/** Whether the drawer stand-in keeps its slot while closed (a Layout that forgot to drop it):
 *  the engine must not draw into a closed drawer. */
let slotAlways = false;

function DrawerPage() {
  const { registerDrawer, drawerSlot, running } = useTour();
  const [open, setOpen] = useState(false);
  useEffect(
    () =>
      registerDrawer(
        () => {
          drawerOpens.push(1);
          setOpen(true);
        },
        () => setOpen(false),
      ),
    [registerDrawer],
  );
  return (
    <div>
      <ShowMeAround />
      <div data-tour="t.pfirst">First</div>
      <button type="button" data-tour="t.menu" onClick={() => setOpen(true)}>
        Menu
      </button>
      {/* As in Layout: the drawer's entries are in the page while it is closed, hidden. */}
      <nav aria-label="Drawer" style={open ? undefined : { display: "none" }}>
        <div data-tour="t.entry">Entry</div>
        <div data-tour="t.entry2">Entry two</div>
        <button type="button" onClick={() => setOpen(false)}>
          Close drawer
        </button>
        {(open || slotAlways) && running && (
          <div data-tour-slot="" ref={drawerSlot} />
        )}
      </nav>
    </div>
  );
}

/** Opens and closes a guide panel's state, as a guide's entry point would. */
function GuideButtons() {
  const guide = useGuide();
  return (
    <>
      <button type="button" onClick={() => guide.openGuide("kraken")}>
        Open guide
      </button>
      <button type="button" onClick={() => guide.closeGuide()}>
        Close guide
      </button>
    </>
  );
}

/** Whether `<PageA>` opens with a `<dialog open>` over it. */
let dialogAtStart = false;

function PageA() {
  const [dialog, setDialog] = useState(dialogAtStart);
  return (
    <div>
      <ShowMeAround />
      <button type="button">Before</button>
      <div data-tour="t.one">One</div>
      {/* The app's route types don't know this test's routes. */}
      <Link to={"/b" as "/"} data-tour="t.go">
        Go to B
      </Link>
      {dialog && (
        <dialog open>
          <button type="button" onClick={() => setDialog(false)}>
            Close dialog
          </button>
        </dialog>
      )}
    </div>
  );
}

/** Holds `<SlowPage>`'s data until the test lets it through. */
let slowGate: { promise: Promise<boolean>; release: () => void } | null = null;
function holdSlowPage() {
  let release = () => {};
  const promise = new Promise<boolean>((r) => (release = () => r(true)));
  slowGate = { promise, release };
  return slowGate;
}

/** A page whose control shows only once its data has loaded (Expenses' month switcher). */
function SlowPage() {
  const { data } = useQuery({
    queryKey: ["slow-page"],
    queryFn: () => slowGate?.promise ?? Promise.resolve(true),
  });
  return (
    <div>
      <ShowMeAround />
      {data ? <div data-tour="t.slow">Loaded</div> : <p>Loading</p>}
    </div>
  );
}

/**
 * What the app puts around the page: the account menu's replay of the page's tour ("Replay",
 * as Layout's item does), a phone Menu button, controls that start a replay and then leave
 * the page (as the account menu and the drawer do), a way to turn tours off, and the tour
 * running now.
 */
function Chrome() {
  const { start, running } = useTour();
  const phone = !useMediaQuery("(min-width: 768px)");
  const id = usePageTour(phone);
  const setOff = useSetToursOff();
  const [gone, setGone] = useState<string[]>([]);
  const leaving = (name: string, returnTo?: "menu") =>
    !gone.includes(name) && (
      <button
        type="button"
        onClick={() => {
          if (!id) return;
          start(id, { replay: true, returnTo });
          setGone((g) => [...g, name]);
        }}
      >
        {name}
      </button>
    );
  return (
    <>
      {id && (
        <button type="button" onClick={() => start(id, { replay: true })}>
          Replay
        </button>
      )}
      <button type="button" data-tour="welcome.menu">
        Phone menu
      </button>
      {leaving("From the drawer", "menu")}
      {leaving("From the account menu")}
      <button type="button" onClick={() => setOff(true)}>
        Turn tours off
      </button>
      <output aria-label="Running tour">{running ?? ""}</output>
    </>
  );
}

function makeRouter(path: string) {
  const root = createRootRoute({
    component: () => (
      <TourProvider>
        <GuideButtons />
        <Chrome />
        <main id="content" tabIndex={-1}>
          <Outlet />
        </main>
      </TourProvider>
    ),
  });
  const page = (p: string, el: () => JSX.Element) =>
    createRoute({ getParentRoute: () => root, path: p, component: el });
  return createRouter({
    routeTree: root.addChildren([
      page("/a", PageA),
      page("/b", () => (
        <div>
          <ShowMeAround />
          <div data-tour="t.two">Two</div>
        </div>
      )),
      page("/c", () => (
        <div>
          <ShowMeAround />
          <p>No tour here</p>
        </div>
      )),
      page("/m2", () => <div data-tour="t.m2last">Last on m2</div>),
      page("/", () => (
        <div>
          <ShowMeAround />
          <div data-tour="t.dstart">Go to Accounts</div>
        </div>
      )),
      page("/m", () => (
        <div>
          <ShowMeAround />
          <div data-tour="t.here">Here</div>
          <div data-tour="t.last">Last</div>
        </div>
      )),
      page("/k", () => <div data-tour="t.k">K</div>),
      page("/s", SlowPage),
      page("/e", () => (
        <div>
          <ShowMeAround />
          <button type="button">First button</button>
          <button type="button">Second button</button>
        </div>
      )),
      page("/w", () => (
        <div>
          <ShowMeAround />
          <div data-tour="t.rail" data-desktop-only="">
            Rail
          </div>
          <div data-tour="t.phone">Phone</div>
          <div data-tour="t.wlast">W last</div>
        </div>
      )),
      page("/p", DrawerPage),
      page("/r", () => (
        <div>
          <ShowMeAround />
          <p>Routed page</p>
        </div>
      )),
      page("/g", () => <div data-tour="t.g">G</div>),
      page("/h", () => (
        <div>
          <ShowMeAround />
          <div data-tour="t.here">Here</div>
          <div data-tour="t.hidden" style={{ display: "none" }}>
            Hidden by CSS
          </div>
          <div data-tour="t.last">
            {"  "}Children{"  "}
          </div>
        </div>
      )),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
}

/** Moves the router the way a link would (an awaited navigate inside act never settles). */
async function nav(router: ReturnType<typeof makeRouter>, to: string) {
  act(() => {
    void router.navigate({ to });
  });
  await waitFor(() => expect(router.state.location.pathname).toBe(to));
}

type Tours = { seen: string[]; off: boolean };

function setup(path: string, tours: Tours = { seen: [], off: false }) {
  const puts: string[] = [];
  const offs: boolean[] = [];
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "u1",
          username: "ana",
          totp_enabled: true,
          setup_completed: true,
          tours,
        },
        csrf_token: "tok",
      }),
    ),
    http.put("/api/v1/auth/tours/:tourId", ({ params }) => {
      puts.push(String(params.tourId));
      return HttpResponse.json({ seen: [params.tourId], off: false });
    }),
    http.put("/api/v1/auth/tours", async ({ request }) => {
      const { off } = (await request.json()) as { off: boolean };
      offs.push(off);
      return HttpResponse.json({ seen: [], off });
    }),
  );
  const router = makeRouter(path);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <TestProviders
      queryClient={queryClient}
      navigate={(opts) => void router.navigate(opts as { to: "/" })}
    >
      <RouterProvider router={router} />
    </TestProviders>,
  );
  return { router, puts, offs, view, queryClient };
}

const tourCard = (name = "Test tour") => screen.findByRole("dialog", { name });
const runningTour = () => screen.getByRole("status", { name: "Running tour" });
const overlay = () => document.querySelector(".z-\\[70\\]");

describe("TourProvider", () => {
  afterEach(() => {
    dialogAtStart = false;
    slowGate = null;
  });

  it("a first visit shows the opening card; Not now marks it seen and it stays away", async () => {
    const user = userEvent.setup();
    const { router, puts } = setup("/a");
    const card = await tourCard();
    expect(within(card).getByText("Intro title")).toBeInTheDocument();
    expect(within(card).getByText("3 steps")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(puts).toEqual(["expenses"]));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
    expect(overlay()).toBeNull();

    await nav(router, "/c");
    await nav(router, "/a");
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
  });

  it("Start, Next, then a click step: clicking the link moves to /b and shows the next step", async () => {
    const user = userEvent.setup();
    const { router, puts } = setup("/a");
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    let card = await tourCard();
    expect(within(card).getByText("One title")).toBeInTheDocument();
    expect(within(card).getByText("1 of 3")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(card).getByRole("button", { name: "Next" })).toHaveFocus(),
    );
    await user.click(within(card).getByRole("button", { name: "Next" }));

    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("Go title")),
    );
    card = await tourCard();
    expect(within(card).getByText("Open B")).toBeInTheDocument();
    // On a click step the highlighted control takes the focus.
    const link = screen.getByRole("link", { name: "Go to B" });
    await waitFor(() => expect(link).toHaveFocus());
    await user.click(link);

    await waitFor(() => expect(router.state.location.pathname).toBe("/b"));
    card = await tourCard();
    await waitFor(() =>
      expect(within(card).getByText("Two title")).toBeInTheDocument(),
    );
    expect(within(card).getByText("3 of 3")).toBeInTheDocument();
    // The tour's own move didn't end it.
    expect(puts).toEqual([]);
    await user.click(within(card).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(puts).toEqual(["expenses"]));
    expect(overlay()).toBeNull();
  });

  it("Next on a click step makes the move itself", async () => {
    const user = userEvent.setup();
    const { router } = setup("/a", { seen: ["expenses"], off: false });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Next" }),
    );
    const card = await tourCard();
    await waitFor(() => expect(within(card).getByText("Go title")));
    await user.click(within(card).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/b"));
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("Two title")),
    );
  });

  it("Back across routes goes back to the step's page", async () => {
    const user = userEvent.setup();
    const { router } = setup("/a", { seen: ["expenses"], off: false });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Next" }),
    );
    await user.click(screen.getByRole("link", { name: "Go to B" }));
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("Two title")),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Back" }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/a"));
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("Go title")),
    );
  });

  it("Esc ends the tour, marks it seen and gives the focus back", async () => {
    const user = userEvent.setup();
    const { puts } = setup("/a");
    const before = await screen.findByRole("button", { name: "Before" });
    before.focus();
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Next",
        }),
      ).toHaveFocus(),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(puts).toEqual(["expenses"]));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
    // Once the page has re-rendered without the tour.
    await waitFor(() => expect(before).toHaveFocus());
  });

  it("Tab stays inside the card", async () => {
    const user = userEvent.setup();
    setup("/a");
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    const card = await tourCard();
    const next = within(card).getByRole("button", { name: "Next" });
    await waitFor(() => expect(next).toHaveFocus());
    await user.tab();
    expect(
      within(card).getByRole("button", { name: "End tour" }),
    ).toHaveFocus();
    await user.tab();
    expect(next).toHaveFocus();
    await user.tab({ shift: true });
    expect(
      within(card).getByRole("button", { name: "End tour" }),
    ).toHaveFocus();
  });

  it("Stop showing tours ends the tour, marks it and turns tours off", async () => {
    const user = userEvent.setup();
    const { puts, offs } = setup("/a");
    await user.click(
      within(await tourCard()).getByRole("button", {
        name: "Stop showing tours",
      }),
    );
    await waitFor(() => expect(offs).toEqual([true]));
    await waitFor(() => expect(puts).toEqual(["expenses"]));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
  });

  it("with tours off nothing starts and Show me around never shows; the menu's replay runs from step 1 and marks the tour seen", async () => {
    const user = userEvent.setup();
    const { puts } = setup("/a", { seen: [], off: true });
    const button = await screen.findByRole("button", { name: "Replay" });
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();

    await user.click(button);
    const card = await tourCard();
    expect(within(card).getByText("One title")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Start" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "End tour" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull(),
    );
    await waitFor(() => expect(puts).toEqual(["expenses"]));
  });

  it("a dialog open on arrival holds the start until it closes", async () => {
    dialogAtStart = true;
    const user = userEvent.setup();
    setup("/a");
    const close = await screen.findByRole("button", { name: "Close dialog" });
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
    await user.click(close);
    expect(await tourCard()).toBeInTheDocument();
  });

  it("the browser's Back mid-tour ends it, marks it, and leaves no overlay", async () => {
    const user = userEvent.setup();
    const { router, puts } = setup("/c");
    await screen.findByText("No tour here");
    await nav(router, "/a");
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("One title")),
    );
    expect(overlay()).not.toBeNull();
    act(() => router.history.back());
    await waitFor(() => expect(router.state.location.pathname).toBe("/c"));
    await waitFor(() => expect(puts).toEqual(["expenses"]));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
    expect(overlay()).toBeNull();
  });

  it("a remount without the tour seen (a reload) offers the opening card again, not step 2", async () => {
    const user = userEvent.setup();
    const first = setup("/a");
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    const card = await tourCard();
    await user.click(within(card).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("Go title")),
    );
    first.view.unmount();
    expect(first.puts).toEqual([]);

    setup("/a");
    const again = await tourCard();
    expect(within(again).getByText("Intro title")).toBeInTheDocument();
    expect(within(again).getByRole("button", { name: "Start" })).toBeVisible();
    expect(within(again).queryByText("2 of 3")).toBeNull();
  });

  it("after a route change, a step whose target never appears is skipped after 2 s and the total drops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup("/m", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    let card = await tourCard("Missing tour");
    expect(within(card).getByText("1 of 3")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Next" }));

    // On /m2 now, waiting for its first step: the card is hidden, a spinner shows after 400 ms.
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Missing tour" })).toBeNull(),
    );
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Missing tour" })).toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(1600));
    card = await tourCard("Missing tour");
    expect(within(card).getByText("Last title")).toBeInTheDocument();
    expect(within(card).getByText("2 of 2")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("a target in the page with no layout box (hidden by CSS) counts as missing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup("/h", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    // A replay on the loaded page knows at once the hidden step won't show.
    const card = await tourCard("Hidden tour");
    expect(within(card).getByText("1 of 2")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Next" }));
    const last = await tourCard("Hidden tour");
    await waitFor(() => expect(within(last).getByText("2 of 2")));
  });

  it("titleFromTarget takes the card's title from the highlighted control's text", async () => {
    const user = userEvent.setup();
    setup("/h", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    // Next from "here" skips the hidden step, known absent, and lands on "last".
    await user.click(
      within(await tourCard("Hidden tour")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Hidden tour" })).getByRole(
          "heading",
          { name: "Children" },
        ),
      ).toBeInTheDocument(),
    );
  });

  it("a last card's extra link ends the tour, marks it, then navigates", async () => {
    const user = userEvent.setup();
    const { router, puts } = setup("/h");
    await user.click(
      within(await tourCard("Hidden tour")).getByRole("button", {
        name: "Start",
      }),
    );
    await act(() => new Promise((r) => setTimeout(r, 2100)));
    await user.click(
      within(await tourCard("Hidden tour")).getByRole("button", {
        name: "Next",
      }),
    );
    const card = await tourCard("Hidden tour");
    await waitFor(() => expect(within(card).getByText("2 of 2")));
    // Done turns secondary beside the link, which is the card's primary.
    expect(within(card).getByRole("button", { name: "Done" })).not.toHaveClass(
      "bg-primary",
    );
    const link = within(card).getByRole("link", { name: "Go to Accounts" });
    expect(link).toHaveClass("bg-primary");
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe("/k"));
    await waitFor(() => expect(puts).toEqual(["networth"]));
    expect(screen.queryByRole("dialog", { name: "Hidden tour" })).toBeNull();
    // The page it leads to has a tour of its own: it comes due on arrival.
    const next = await tourCard("K tour");
    expect(within(next).getByText("K intro")).toBeInTheDocument();
  });

  it("while nothing is drawn yet, Esc is a silent reset: no mark, and Tab is left alone", async () => {
    const user = userEvent.setup();
    const { puts } = setup("/e");
    // The tour starts with nothing to show: nothing is drawn.
    await waitFor(() => expect(runningTour()).toHaveTextContent("investments"));
    expect(overlay()).toBeNull();
    const first = screen.getByRole("button", { name: "First button" });
    first.focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Second button" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(runningTour()).toHaveTextContent(""));
    await new Promise((r) => setTimeout(r, 300));
    expect(puts).toEqual([]);
    expect(screen.queryByRole("dialog", { name: "Empty tour" })).toBeNull();
    // A tour that gave up for want of anything to show isn't held back: nothing to offer.
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
  });

  it("while nothing is drawn yet, a route change is a silent reset with no mark", async () => {
    const { router, puts } = setup("/e");
    await waitFor(() => expect(runningTour()).toHaveTextContent("investments"));
    await nav(router, "/c");
    await new Promise((r) => setTimeout(r, 300));
    expect(puts).toEqual([]);
    expect(overlay()).toBeNull();
  });

  it("while nothing is drawn yet, leaving a tour whose steps carry routes is a silent reset: no mark, no card", async () => {
    const { router, puts } = setup("/r");
    await screen.findByText("Routed page");
    await waitFor(() => expect(runningTour()).toHaveTextContent("admin"));
    // Any frame showing its card would be caught here.
    let flashed = false;
    const seen = new MutationObserver(() => {
      if (document.querySelector('[aria-label="Routed tour"]')) flashed = true;
    });
    seen.observe(document.body, { subtree: true, childList: true });
    await nav(router, "/c");
    await new Promise((r) => setTimeout(r, 300));
    seen.disconnect();
    expect(flashed).toBe(false);
    expect(puts).toEqual([]);
    expect(overlay()).toBeNull();
  });

  it("crossing 768px refilters the steps; a target without a box shows its card with no cut-out", async () => {
    const user = userEvent.setup();
    setup("/w", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    const card = await tourCard("Width tour");
    expect(within(card).getByText("Rail title")).toBeInTheDocument();
    expect(within(card).getByText("1 of 2")).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('[data-pane="hole"]')).not.toBeNull(),
    );

    setWide(false);
    const after = await tourCard("Width tour");
    await waitFor(() => expect(within(after).getByText("1 of 3")));
    expect(within(after).getByText("Rail title")).toBeInTheDocument();
    // The rail entry has no box on a phone: no cut-out at 0,0, the card alone.
    await waitFor(() =>
      expect(document.querySelector('[data-pane="hole"]')).toBeNull(),
    );
    await user.click(within(after).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Width tour" })).getByText(
          "Phone title",
        ),
      ),
    );
  });

  it("a click step without `to`: clicking the control moves on once the next step's control shows", async () => {
    const user = userEvent.setup();
    setup("/p", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    await user.click(
      within(await tourCard("Drawer tour")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Drawer tour" })).getByText(
          "Open the menu",
        ),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Menu" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Drawer tour" })).getByText(
          "Entry title",
        ),
      ),
    );
    expect(drawerOpens).toEqual([]);
  });

  it("a click step without `to`: Next opens the registered drawer, then moves on", async () => {
    const user = userEvent.setup();
    setup("/p", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    await user.click(
      within(await tourCard("Drawer tour")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Drawer tour" })).getByText(
          "Open the menu",
        ),
      ),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Drawer tour" })).getByRole(
        "button",
        { name: "Next" },
      ),
    );
    expect(drawerOpens).toEqual([1]);
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Drawer tour" })).getByText(
          "Entry title",
        ),
      ),
    );
  });

  it("a guide panel open on arrival holds the start until it closes", async () => {
    const user = userEvent.setup();
    const { router } = setup("/c");
    await screen.findByText("No tour here");
    await user.click(screen.getByRole("button", { name: "Open guide" }));
    await nav(router, "/g");
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog", { name: "Guide tour" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close guide" }));
    expect(await tourCard("Guide tour")).toBeInTheDocument();
  });

  it("a tour that ends on another tour's page holds that one back: Show me around shows with the page, replays it, and never comes back", async () => {
    const user = userEvent.setup();
    const { router, puts } = setup("/a");
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("One title")),
    );
    // Never while a tour runs, even one of another page.
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();

    // A link out of the tour ends it on /m, whose own tour has not been seen.
    await nav(router, "/m");
    await waitFor(
      () =>
        expect(
          screen.getByRole("button", { name: "Show me around" }),
        ).toBeInTheDocument(),
      // With the page, not after the auto start's settling time.
      { timeout: 100 },
    );
    await waitFor(() => expect(puts).toEqual(["expenses"]));
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog", { name: "Missing tour" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Show me around" }));
    const card = await tourCard("Missing tour");
    // A replay: no opening card.
    expect(within(card).getByText("Here title")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Start" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "End tour" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Missing tour" })).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
    await waitFor(() => expect(puts).toEqual(["expenses", "plan"]));
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
  });

  it("Show me around stays away on a first visit, once the tour is seen, and with tours off", async () => {
    const first = setup("/a");
    await tourCard();
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
    first.view.unmount();

    for (const tours of [
      { seen: ["expenses"], off: false },
      { seen: [], off: true },
    ]) {
      const { view } = setup("/a", tours);
      await screen.findByRole("button", { name: "Replay" });
      await new Promise((r) => setTimeout(r, 400));
      expect(
        screen.queryByRole("button", { name: "Show me around" }),
      ).toBeNull();
      expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();
      view.unmount();
    }
  });

  it("turning tours off hides a held Show me around at once", async () => {
    const user = userEvent.setup();
    const { router } = setup("/a");
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("One title")),
    );
    await nav(router, "/m");
    await screen.findByRole("button", { name: "Show me around" });
    await user.click(screen.getByRole("button", { name: "Turn tours off" }));
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
    // The menu's replay stays.
    expect(screen.getByRole("button", { name: "Replay" })).toBeInTheDocument();
  });

  it("a seen write that failed never brings Show me around back", async () => {
    const user = userEvent.setup();
    const { router, queryClient } = setup("/a");
    server.use(
      http.put(
        "/api/v1/auth/tours/plan",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    await user.click(
      within(await tourCard()).getByRole("button", { name: "Start" }),
    );
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("One title")),
    );
    await nav(router, "/m");
    await user.click(
      await screen.findByRole("button", { name: "Show me around" }),
    );
    await user.click(
      within(await tourCard("Missing tour")).getByRole("button", {
        name: "End tour",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Missing tour" })).toBeNull(),
    );
    // The server still says unseen; the write waiting to be retried wins.
    await act(() => queryClient.refetchQueries({ queryKey: ["session"] }));
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Missing tour" })).toBeNull();
  });

  it("a replay on a page missing some steps counts only what is there: 1 of 1, Done", async () => {
    registerTour({
      id: "dashboard",
      icon: null,
      opening: false,
      matches: () => false,
      steps: [
        { id: "start", target: "t.dstart", kind: "look", optional: true },
        { id: "months", target: "t.months", kind: "look", optional: true },
        { id: "categories", target: "t.cats", kind: "look", optional: true },
      ],
    });
    const user = userEvent.setup();
    setup("/", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    const card = await screen.findByRole("dialog");
    expect(within(card).getByText("1 of 1")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Done" })).toBeVisible();
  });

  it("a replay asked for while the page still loads waits for it, and skips nothing", async () => {
    registerTour({
      id: "accounts",
      icon: null,
      opening: true,
      matches: (p) => p === "/s",
      steps: [intro, { id: "kone", target: "t.slow", kind: "look" }],
    });
    const gate = holdSlowPage();
    const user = userEvent.setup();
    setup("/s", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    // Its control isn't in the page yet: the replay waits rather than count it missing.
    expect(screen.getByText("Loading")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "K tour" })).toBeNull();

    act(() => gate.release());
    const card = await tourCard("K tour");
    expect(within(card).getByText("K one")).toBeInTheDocument();
    expect(within(card).getByText("1 of 1")).toBeInTheDocument();
  });

  it("a replay counts the closed drawer's entries that are in the page, not the ones it doesn't list", async () => {
    const user = userEvent.setup();
    setup("/p", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    expect(
      within(await tourCard("Drawer tour")).getByText("1 of 4"),
    ).toBeInTheDocument();
  });

  it("on a phone, the opening card leaves out drawer entries not in the page, and no step waits for them", async () => {
    wide = false;
    const user = userEvent.setup();
    const { puts } = setup("/p");
    const opening = await tourCard("Drawer tour");
    expect(within(opening).getByText("4 steps")).toBeInTheDocument();
    await user.click(within(opening).getByRole("button", { name: "Start" }));
    const card = () => screen.getByRole("dialog", { name: "Drawer tour" });
    await waitFor(() => expect(within(card()).getByText("D first")));
    expect(within(card()).getByText("1 of 4")).toBeInTheDocument();
    await user.click(within(card()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(within(card()).getByText("Open the menu")));
    await user.click(within(card()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(within(card()).getByText("Entry title")));
    expect(within(card()).getByText("3 of 4")).toBeInTheDocument();
    await user.click(within(card()).getByRole("button", { name: "Next" }));
    // Straight on: the unlisted entry was known missing from the start (no 2 s wait).
    await waitFor(() => expect(within(card()).getByText("Entry two title")), {
      timeout: 300,
    });
    expect(within(card()).getByText("4 of 4")).toBeInTheDocument();
    expect(screen.queryByText("Unlisted title")).toBeNull();
    // Done in the drawer: it closes, the tour is marked once, the Menu button has the focus.
    await user.click(within(card()).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus(),
    );
    expect(puts).toEqual(["children"]);
  });

  it("a phone tour that ends in the drawer closes it and gives the focus to the Menu button", async () => {
    wide = false;
    const user = userEvent.setup();
    setup("/p", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    const card = () => screen.getByRole("dialog", { name: "Drawer tour" });
    await tourCard("Drawer tour");
    await user.click(within(card()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(within(card()).getByText("Open the menu")));
    await user.click(within(card()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(within(card()).getByText("Entry title")));
    await user.click(within(card()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(within(card()).getByText("Entry two title")));
    expect(card().closest("[data-tour-slot]")).not.toBeNull();
    await user.click(within(card()).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Drawer tour" })).toBeNull(),
    );
    expect(screen.getByText("Entry")).not.toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus(),
    );
  });

  it("a tour registered after the page has settled (its module loaded late) still starts", async () => {
    const def = TOURS.get("trackers");
    TOURS.delete("trackers");
    setup("/g");
    await screen.findByText("G");
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog", { name: "Guide tour" })).toBeNull();
    act(() => registerTour(def!));
    expect(await tourCard("Guide tour")).toBeInTheDocument();
  });

  it("when a replay ends, the focus goes back to the control that started it", async () => {
    const user = userEvent.setup();
    setup("/a", { seen: [], off: true });
    const button = await screen.findByRole("button", { name: "Replay" });
    await user.click(button);
    const card = await tourCard();
    await user.click(within(card).getByRole("button", { name: "End tour" }));
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("a replay from the phone drawer, whose control is gone at the end, gives the focus to the Menu button", async () => {
    const user = userEvent.setup();
    setup("/a", { seen: [], off: true });
    await user.click(
      await screen.findByRole("button", { name: "From the drawer" }),
    );
    const card = await tourCard();
    await user.click(within(card).getByRole("button", { name: "End tour" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Phone menu" })).toHaveFocus(),
    );
  });

  it("a replay from a control that is gone at the end, not in the drawer, gives the focus to the page", async () => {
    const user = userEvent.setup();
    setup("/a", { seen: [], off: true });
    await user.click(
      await screen.findByRole("button", { name: "From the account menu" }),
    );
    const card = await tourCard();
    await user.click(within(card).getByRole("button", { name: "End tour" }));
    await waitFor(() =>
      expect(document.getElementById("content")).toHaveFocus(),
    );
  });

  it("on a phone with the drawer closed, the card is drawn in the page, not in a closed drawer's slot", async () => {
    wide = false;
    slotAlways = true;
    const user = userEvent.setup();
    setup("/p", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    const card = await tourCard("Drawer tour");
    expect(card.closest("[data-tour-slot]")).toBeNull();
    expect(card.closest("nav")).toBeNull();
    await waitFor(() => expect(card.closest(".invisible")).toBeNull());
  });

  it("the drawer opened by the Menu step takes the card into its slot, and closing it brings it back", async () => {
    wide = false;
    const user = userEvent.setup();
    setup("/p", { seen: [], off: true });
    await user.click(await screen.findByRole("button", { name: "Replay" }));
    let card = await tourCard("Drawer tour");
    expect(card.closest("[data-tour-slot]")).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Drawer tour" })).getByText(
          "Open the menu",
        ),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Menu" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "Drawer tour" })).getByText(
          "Entry title",
        ),
      ),
    );
    card = screen.getByRole("dialog", { name: "Drawer tour" });
    expect(card.closest("[data-tour-slot]")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Close drawer" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("dialog", { name: "Drawer tour" })
          .closest("[data-tour-slot]"),
      ).toBeNull(),
    );
  });
});
