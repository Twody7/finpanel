import { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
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
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { resetPendingTours } from "./api";
import { TOURS, registerTour } from "./registry";
import { ShowMeAround } from "./ShowMeAround";
import { TourProvider } from "./TourProvider";
import type { TourStep } from "./types";

// jsdom lays nothing out, so every element has no client rects. The engine treats an element
// without a layout box as missing (a control hidden by CSS at this width): here, an element
// has one unless it or an ancestor is display:none.
const realRects = Element.prototype.getClientRects;
beforeAll(() => {
  Element.prototype.getClientRects = function (this: Element) {
    for (let e: Element | null = this as Element; e; e = e.parentElement)
      if (getComputedStyle(e).display === "none")
        return [] as unknown as DOMRectList;
    return [this.getBoundingClientRect()] as unknown as DOMRectList;
  };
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
    matches: (p) => p === "/m",
    steps: [
      intro,
      { id: "here", target: "t.here", kind: "look" },
      { id: "never", target: "t.never", kind: "look", optional: true },
      { id: "last", target: "t.last", kind: "look" },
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
        extra: { to: "/c", labelKey: "tours.welcome.goToAccounts" },
      },
    ],
  });
});
afterEach(() => {
  TOURS.clear();
  vi.useRealTimers();
});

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

function makeRouter(path: string) {
  const root = createRootRoute({
    component: () => (
      <TourProvider>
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
      page("/m", () => (
        <div>
          <ShowMeAround />
          <div data-tour="t.here">Here</div>
          <div data-tour="t.last">Last</div>
        </div>
      )),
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
const overlay = () => document.querySelector(".z-\\[70\\]");

describe("TourProvider", () => {
  afterEach(() => {
    dialogAtStart = false;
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
    await user.click(
      await screen.findByRole("button", { name: "Show me around" }),
    );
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
    await user.click(
      await screen.findByRole("button", { name: "Show me around" }),
    );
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
    expect(before).toHaveFocus();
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

  it("with tours off nothing starts, but Show me around replays from step 1 and marks nothing", async () => {
    const user = userEvent.setup();
    const { puts } = setup("/a", { seen: [], off: true });
    const button = await screen.findByRole("button", {
      name: "Show me around",
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull();

    await user.click(button);
    const card = await tourCard();
    expect(within(card).getByText("One title")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Start" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "End tour" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Test tour" })).toBeNull(),
    );
    expect(puts).toEqual([]);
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

  it("a step whose target never appears is skipped after 2 s and the total drops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    setup("/m", { seen: [], off: true });
    await user.click(
      await screen.findByRole("button", { name: "Show me around" }),
    );
    let card = await tourCard("Missing tour");
    expect(within(card).getByText("1 of 3")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Next" }));

    // Waiting: the card is hidden, a spinner shows after 400 ms.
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
    await user.click(
      await screen.findByRole("button", { name: "Show me around" }),
    );
    const card = await tourCard("Hidden tour");
    expect(within(card).getByText("1 of 3")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Next" }));
    await act(() => vi.advanceTimersByTimeAsync(2100));
    const last = await tourCard("Hidden tour");
    expect(within(last).getByText("2 of 2")).toBeInTheDocument();
  });

  it("titleFromTarget takes the card's title from the highlighted control's text", async () => {
    const user = userEvent.setup();
    setup("/h", { seen: [], off: true });
    await user.click(
      await screen.findByRole("button", { name: "Show me around" }),
    );
    await act(() => new Promise((r) => setTimeout(r, 2100)));
    // Next from "here" waits out the hidden step, then lands on "last".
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
    await waitFor(() => expect(router.state.location.pathname).toBe("/c"));
    await waitFor(() => expect(puts).toEqual(["networth"]));
    expect(screen.queryByRole("dialog", { name: "Hidden tour" })).toBeNull();
    expect(overlay()).toBeNull();
  });

  it("Show me around is hidden while a tour runs and absent where there is no tour", async () => {
    const user = userEvent.setup();
    const { router } = setup("/c", { seen: [], off: true });
    await screen.findByText("No tour here");
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();

    await nav(router, "/a");
    const button = await screen.findByRole("button", {
      name: "Show me around",
    });
    await user.click(button);
    await tourCard();
    expect(screen.queryByRole("button", { name: "Show me around" })).toBeNull();
  });
});
