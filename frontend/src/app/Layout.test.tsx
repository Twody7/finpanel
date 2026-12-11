import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { Layout } from "./Layout";
import { TOURS, registerTour } from "./tours/registry";
import { TourContext, type TourApi } from "./tours/TourContext";
import type { TourStep } from "./tours/types";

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

test("the collapsed rail keeps every link named, and the current one marked", async () => {
  showAt("/expenses");
  // Labels are visually hidden in the 64px rail, never removed: links keep their names.
  const expenses = await screen.findByRole("link", { name: "Expenses" });
  expect(expenses).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Admin" })).toBeInTheDocument();
});

test("Keep sidebar open pins the rail, remembers it, and becomes Collapse sidebar", async () => {
  localStorage.removeItem("sidebarPinned");
  showAt("/");
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /keep sidebar open/i }),
  );
  expect(localStorage.getItem("sidebarPinned")).toBe("true");
  // An action name rather than a pressed state: the button says what it will do.
  await user.click(screen.getByRole("button", { name: /collapse sidebar/i }));
  expect(localStorage.getItem("sidebarPinned")).toBe("false");
  expect(
    screen.getByRole("button", { name: /keep sidebar open/i }),
  ).toBeInTheDocument();
  localStorage.removeItem("sidebarPinned");
});

test("the account button holds the theme and Log out, and Esc returns to it", async () => {
  showAt("/");
  const user = userEvent.setup();
  const account = await screen.findByRole("button", { name: /^account/i });
  expect(account).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: /log out/i })).toBeNull();
  await user.click(account);
  expect(account).toHaveAttribute("aria-expanded", "true");
  const panel = screen.getByRole("group", { name: /^account$/i });
  // Light and Dark only: "follow the OS" stays the default until the first choice.
  expect(within(panel).getAllByRole("radio")).toHaveLength(2);
  expect(
    within(panel).getByRole("button", { name: /log out/i }),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(account).toHaveAttribute("aria-expanded", "false");
  expect(account).toHaveFocus();
});

test("Log out closes the guide, so the next sign-in in this tab starts without it", async () => {
  const closed = vi.fn();
  window.addEventListener("finpanel:guide-sign-out", closed);
  showAt("/");
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^account/i }));
  await user.click(screen.getByRole("button", { name: /log out/i }));
  await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
  window.removeEventListener("finpanel:guide-sign-out", closed);
});

test("Hide amounts is one switch that remembers its state", async () => {
  localStorage.removeItem("finpanel.hideAmounts");
  showAt("/");
  const toggle = await screen.findByRole("button", { name: /hide amounts/i });
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  await userEvent.setup().click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(localStorage.getItem("finpanel.hideAmounts")).toBe("true");
  localStorage.removeItem("finpanel.hideAmounts");
});

test("the bell opens the notifications drawer with a card per notification", async () => {
  showAt("/");
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /^notifications/i }),
  );
  const drawer = await screen.findByRole("dialog", { name: /notifications/i });
  // No accounts yet in this fixture: the setup reminder is the one card, and it can be
  // dismissed (only critical problems can't).
  expect(
    await within(drawer).findByRole("link", { name: /connect a bank/i }),
  ).toBeInTheDocument();
  expect(
    within(drawer).getByRole("button", { name: /dismiss: connect a bank/i }),
  ).toBeInTheDocument();
});

test("on a phone the drawer closes from its backdrop only when pressed and released there", async () => {
  const realMatchMedia = window.matchMedia;
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
  try {
    showAt("/");
    const user = userEvent.setup();
    const menu = await screen.findByRole("button", { name: "Menu" });
    await user.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    const drawer = document.getElementById("main-nav") as HTMLElement;
    const backdrop = drawer.previousElementSibling as HTMLElement;

    // A press that starts in the drawer never closes it, wherever it is released.
    fireEvent.pointerDown(drawer);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(menu).toHaveAttribute("aria-expanded", "true");

    await user.click(backdrop);
    expect(menu).toHaveAttribute("aria-expanded", "false");
  } finally {
    window.matchMedia = realMatchMedia;
  }
});

test("a household whose menu setting is unset gets no Children entry", async () => {
  showAt("/expenses");
  await screen.findByRole("link", { name: "Expenses" });
  expect(screen.getByRole("link", { name: "Investments" })).toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "Children" }),
  ).not.toBeInTheDocument();
});

test("the Children entry appears in the menu only once switched on", async () => {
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
          value: ["home", "expenses", "plan", "investments", "children"],
        },
      ]),
    ),
  );
  showAt("/expenses");
  const link = await screen.findByRole("link", { name: "Children" });
  expect(link).toHaveAttribute("href", "/children");
});

function childrenMenu(children: { id: string; name: string }[] | "pending") {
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
          value: ["home", "expenses", "plan", "investments", "children"],
        },
      ]),
    ),
    http.get("/api/v1/household/children", async () => {
      if (children === "pending") return new Promise<never>(() => {});
      return HttpResponse.json({
        enabled: true,
        children: children.map((c) => ({ ...c, holdings: 0, accounts: 0 })),
      });
    }),
  );
}

test("the menu says Child when there is exactly one", async () => {
  childrenMenu([{ id: "c1", name: "Leo" }]);
  showAt("/expenses");
  expect(await screen.findByRole("link", { name: "Child" })).toHaveAttribute(
    "href",
    "/children",
  );
});

test("the menu says Children for two children", async () => {
  childrenMenu([
    { id: "c1", name: "Leo" },
    { id: "c2", name: "Rui" },
  ]);
  showAt("/expenses");
  expect(
    await screen.findByRole("link", { name: "Children" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Child" })).not.toBeInTheDocument();
});

test("the menu says Children while the children load", async () => {
  childrenMenu("pending");
  showAt("/expenses");
  expect(
    await screen.findByRole("link", { name: "Children" }),
  ).toBeInTheDocument();
});

test("the menu shows Net worth after Investments, on by default", async () => {
  showAt("/expenses");
  const link = await screen.findByRole("link", { name: "Net worth" });
  expect(link).toHaveAttribute("href", "/net-worth");
  const nav = link.closest("nav")!;
  const names = within(nav)
    .getAllByRole("link")
    .map((l) => l.textContent);
  expect(names.indexOf("Net worth")).toBe(names.indexOf("Investments") + 1);
});

test("the menu shows Utilities after Net worth, on by default", async () => {
  showAt("/expenses");
  const link = await screen.findByRole("link", { name: "Utilities" });
  expect(link).toHaveAttribute("href", "/utilities");
  expect(link.querySelector("svg")).toHaveClass("lucide-gauge");
  const nav = link.closest("nav")!;
  const names = within(nav)
    .getAllByRole("link")
    .map((l) => l.textContent);
  expect(names.indexOf("Utilities")).toBe(names.indexOf("Net worth") + 1);
});

test("the menu leaves Net worth out once it is switched off", async () => {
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
          value: ["home", "expenses", "plan", "investments"],
        },
      ]),
    ),
  );
  showAt("/expenses");
  await screen.findByRole("link", { name: "Investments" });
  // The default menu shows it until the stored setting arrives.
  await waitFor(() =>
    expect(
      screen.queryByRole("link", { name: "Net worth" }),
    ).not.toBeInTheDocument(),
  );
});

describe("Trackers in the menu", () => {
  const tracker = (
    id: string,
    name: string,
    sort_order: number,
    extra = {},
  ) => ({
    id,
    name,
    kind: "both",
    income_counted_in: null,
    spending_counted_in: null,
    sort_order,
    archived_at: null,
    category_count: 0,
    account_ids: [],
    in_use: false,
    ...extra,
  });
  const listed = [
    tracker("t2", "Cabin build", 2),
    tracker("t1", "Pottery stall", 1),
    tracker("t3", "Old stall", 0, { archived_at: "2026-01-01T00:00:00Z" }),
  ];

  function showTrackers(path: string) {
    const rootRoute = createRootRoute({
      component: () => (
        <TestProviders>
          <Layout>
            <p>content</p>
          </Layout>
        </TestProviders>
      ),
    });
    const page = createRoute({
      getParentRoute: () => rootRoute,
      path: "/trackers/{-$tab}",
    });
    const home = createRoute({ getParentRoute: () => rootRoute, path: "/" });
    render(
      <RouterProvider
        router={createRouter({
          routeTree: rootRoute.addChildren([page, home]),
          history: createMemoryHistory({ initialEntries: [path] }),
        })}
      />,
    );
  }

  beforeEach(() => localStorage.removeItem("finpanel.lastTracker"));

  test("there is no entry while no active tracker exists", async () => {
    server.use(
      http.get("/api/v1/trackers", () => HttpResponse.json([listed[2]])),
    );
    showTrackers("/");
    await screen.findByRole("link", { name: "Dashboard" });
    expect(screen.queryByRole("button", { name: "Trackers" })).toBeNull();
  });

  // jsdom's default media: a desktop with no hover (a touch tablet), rail collapsed.
  const trackersButton = () =>
    screen.findByRole("button", { name: "Trackers" });
  const namesList = () =>
    document.getElementById(
      screen
        .getByRole("button", { name: "Trackers" })
        .getAttribute("aria-controls")!,
    )!;

  test("the names are closed by default, even on a tracker page", async () => {
    server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
    showTrackers("/trackers/t2");
    const parent = await trackersButton();
    expect(parent).toHaveAttribute("aria-expanded", "false");
    expect(namesList()).not.toBeVisible();
    expect(screen.queryByRole("link", { name: "Cabin build" })).toBeNull();
    // Lit on any tracker page, but not itself the current page.
    expect(parent).toHaveClass("active");
    expect(parent).not.toHaveAttribute("aria-current");
  });

  test("a click on the collapsed rail opens the rail and the names, in order, the current one marked", async () => {
    server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
    showTrackers("/trackers/t2");
    const user = userEvent.setup();
    const parent = await trackersButton();
    await user.click(parent);
    expect(parent).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("main-nav")).toHaveClass("w-sidebar");
    const list = screen.getByRole("list", { name: "Trackers" });
    expect(list).toBe(namesList());
    const links = within(list).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([
      "Pottery stall",
      "Cabin build",
    ]);
    expect(links[1]).toHaveAttribute("aria-current", "page");
    expect(links[0]).not.toHaveAttribute("aria-current");
  });

  test("Enter and Space toggle the names, focus stays on the button and the chevron turns", async () => {
    server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
    showTrackers("/");
    const user = userEvent.setup();
    const parent = await trackersButton();
    // Tabbing in opens the rail; the names stay closed until asked for.
    parent.focus();
    const chevron = parent.querySelector("svg.lucide-chevron-down")!;
    expect(chevron).toHaveClass("-rotate-90");
    await user.keyboard("{Enter}");
    expect(parent).toHaveAttribute("aria-expanded", "true");
    expect(parent).toHaveFocus();
    expect(chevron).not.toHaveClass("-rotate-90");
    await user.keyboard(" ");
    expect(parent).toHaveAttribute("aria-expanded", "false");
    expect(namesList()).not.toBeVisible();
  });

  test("on a touch rail, a press outside or picking a tracker folds it all away", async () => {
    server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
    showTrackers("/");
    const user = userEvent.setup();
    await user.click(await trackersButton());
    const nav = document.getElementById("main-nav")!;
    expect(nav).toHaveClass("w-sidebar");
    fireEvent.pointerDown(screen.getByText("content"));
    await waitFor(() => expect(nav).toHaveClass("w-rail"));
    expect(screen.getByRole("button", { name: "Trackers" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    await user.click(screen.getByRole("button", { name: "Trackers" }));
    await user.click(screen.getByRole("link", { name: "Cabin build" }));
    await waitFor(() => expect(nav).toHaveClass("w-rail"));
    expect(screen.getByRole("button", { name: "Trackers" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("with a mouse, the names close as the hover rail folds away", async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
    try {
      server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
      showTrackers("/");
      const user = userEvent.setup();
      const parent = await trackersButton();
      const nav = document.getElementById("main-nav")!;
      await user.click(parent);
      expect(parent).toHaveAttribute("aria-expanded", "true");
      fireEvent.mouseLeave(nav);
      await waitFor(() => expect(nav).toHaveClass("w-rail"));
      expect(parent).toHaveAttribute("aria-expanded", "false");
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  test("while pinned, the names stay open from one tracker to the next", async () => {
    localStorage.setItem("sidebarPinned", "true");
    try {
      server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
      showTrackers("/trackers/t1");
      const user = userEvent.setup();
      const parent = await trackersButton();
      await user.click(parent);
      await user.click(screen.getByRole("link", { name: "Cabin build" }));
      await waitFor(() =>
        expect(
          screen.getByRole("link", { name: "Cabin build" }),
        ).toHaveAttribute("aria-current", "page"),
      );
      expect(parent).toHaveAttribute("aria-expanded", "true");
    } finally {
      localStorage.removeItem("sidebarPinned");
    }
  });

  test("the phone drawer opens with the names closed", async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
    try {
      server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
      showTrackers("/");
      const user = userEvent.setup();
      const menu = await screen.findByRole("button", { name: "Menu" });
      await user.click(menu);
      const parent = await trackersButton();
      expect(parent).toHaveAttribute("aria-expanded", "false");
      await user.click(parent);
      expect(parent).toHaveAttribute("aria-expanded", "true");
      await user.click(screen.getByRole("button", { name: "Close menu" }));
      await user.click(menu);
      expect(await trackersButton()).toHaveAttribute("aria-expanded", "false");
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  test("on a short window the page links scroll, each at its height, and the footer stays put", async () => {
    server.use(http.get("/api/v1/trackers", () => HttpResponse.json(listed)));
    showTrackers("/");
    const parent = await screen.findByRole("button", { name: "Trackers" });
    const column = screen
      .getByRole("link", { name: "Dashboard" })
      .closest(".overflow-y-auto")!;
    expect(column).toBeTruthy();
    // A flex column's children shrink before it overflows (and an overflow-hidden link
    // has no floor), so the page links squashed to 18px rows instead of scrolling.
    const items = [...column.children];
    expect(items).toContain(parent.parentElement);
    for (const item of items) expect(item).toHaveClass("shrink-0");
    // Hide amounts, Notifications and Admin sit outside the scrolling links, pinned at the
    // bottom: opening the rail (sub-items appearing) never moves them from under the pointer.
    const admin = screen.getByRole("link", { name: "Admin" });
    expect(column).not.toContainElement(admin);
    expect(column).not.toContainElement(
      screen.getByRole("button", { name: "Hide amounts" }),
    );
    const footer = admin.closest(".shrink-0:not(a)")!;
    expect(footer.parentElement).toBe(column.parentElement);
    expect(footer.previousElementSibling).toBe(column);
  });
});

describe("guided tours in the layout", () => {
  const phone = () =>
    ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;

  function api(over: Partial<TourApi> = {}): TourApi {
    return {
      running: null,
      held: null,
      start: vi.fn(),
      holdsRail: false,
      drawerSlot: vi.fn(),
      registerDrawer: vi.fn(),
      ...over,
    };
  }

  function showWith(value: TourApi, path = "/") {
    const rootRoute = createRootRoute({
      component: () => (
        <TestProviders>
          <TourContext.Provider value={value}>
            <Layout>
              <p>content</p>
            </Layout>
          </TourContext.Provider>
        </TestProviders>
      ),
    });
    const child = (p: string) =>
      createRoute({ getParentRoute: () => rootRoute, path: p });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        child("/"),
        child("/expenses/{-$tab}"),
        child("/admin/{-$tab}"),
      ]),
      history: createMemoryHistory({ initialEntries: [path] }),
    });
    return render(<RouterProvider router={router} />);
  }

  const look = (id: string, device?: "phone" | "desktop"): TourStep => ({
    id,
    target: `t.${id}`,
    kind: "look",
    ...(device ? { device } : {}),
  });
  const intro: TourStep = { id: "intro", target: null, kind: "centred" };
  /** The page tours the menus may offer (the real ones register with their pages). */
  function registerPageTours() {
    registerTour({
      id: "dashboard",
      icon: null,
      opening: false,
      matches: () => false,
      steps: [look("months")],
    });
    registerTour({
      id: "accounts",
      icon: null,
      opening: true,
      matches: (p) => p === "/admin/accounts",
      steps: [intro, look("list")],
    });
    registerTour({
      id: "admin",
      icon: null,
      opening: true,
      matches: (p) => p.startsWith("/admin") && p !== "/admin/accounts",
      steps: [intro, look("tabs")],
    });
  }
  afterEach(() => TOURS.clear());

  async function openAccountMenu() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^account/i }));
    return { user, panel: screen.getByRole("group", { name: /^account$/i }) };
  }

  const nav = () => document.getElementById("main-nav") as HTMLElement;

  test("the rail stays expanded while the tour holds it, and folds when it lets go", async () => {
    const view = showWith(api({ holdsRail: true }));
    await screen.findByRole("link", { name: "Dashboard" });
    expect(nav()).toHaveClass("w-sidebar");
    view.unmount();
    showWith(api({ holdsRail: false }));
    await screen.findByRole("link", { name: "Dashboard" });
    expect(nav()).toHaveClass("w-rail");
  });

  test("the account menu's Welcome tour closes it and starts the welcome as a replay", async () => {
    const value = api();
    showWith(value);
    const user = userEvent.setup();
    const account = await screen.findByRole("button", { name: /^account/i });
    await user.click(account);
    await user.click(screen.getByRole("button", { name: "Welcome tour" }));
    expect(value.start).toHaveBeenCalledWith("welcome", { replay: true });
    expect(account).toHaveAttribute("aria-expanded", "false");
  });

  test("on a phone the drawer's footer has Welcome tour, which closes the drawer first", async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = phone;
    try {
      const value = api();
      showWith(value);
      const user = userEvent.setup();
      const menu = await screen.findByRole("button", { name: "Menu" });
      await user.click(menu);
      await user.click(screen.getByRole("button", { name: "Welcome tour" }));
      // Its control is gone once the drawer closes: the focus comes back to Menu.
      expect(value.start).toHaveBeenCalledWith("welcome", {
        replay: true,
        returnTo: "menu",
      });
      expect(menu).toHaveAttribute("aria-expanded", "false");
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  test.each([
    ["/", "Dashboard tour", "dashboard"],
    ["/admin/accounts", "Accounts tour", "accounts"],
    ["/admin/integrations", "Admin tour", "admin"],
  ])(
    "on %s the account menu offers the %s right below Welcome tour, even with tours off",
    async (path, label, id) => {
      registerPageTours();
      const value = api();
      // The test session carries no tours: it reads as off.
      showWith(value, path);
      const { user, panel } = await openAccountMenu();
      const welcome = within(panel).getByRole("button", {
        name: "Welcome tour",
      });
      const item = within(panel).getByRole("button", { name: label });
      expect(welcome.nextElementSibling).toBe(item);
      expect(item).toHaveClass("w-full", "justify-start");
      await user.click(item);
      expect(value.start).toHaveBeenCalledWith(id, { replay: true });
      expect(screen.getByRole("button", { name: /^account/i })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    },
  );

  test("the account menu offers no page tour where the page has none, or none on this device", async () => {
    registerPageTours();
    // Expenses has no tour registered here.
    const first = showWith(api(), "/expenses");
    let { panel } = await openAccountMenu();
    expect(
      within(panel)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Welcome tour", "Log out"]);
    first.unmount();

    // A tour whose steps are all for phones has nothing to show on a desktop.
    TOURS.clear();
    registerTour({
      id: "dashboard",
      icon: null,
      opening: false,
      matches: () => false,
      steps: [look("months", "phone")],
    });
    showWith(api(), "/");
    ({ panel } = await openAccountMenu());
    expect(
      within(panel).queryByRole("button", { name: "Dashboard tour" }),
    ).toBeNull();
  });

  test("on a phone the drawer's footer offers the page's tour below Welcome tour, closing the drawer first", async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = phone;
    try {
      registerPageTours();
      const value = api();
      showWith(value, "/admin/accounts");
      const user = userEvent.setup();
      const menu = await screen.findByRole("button", { name: "Menu" });
      await user.click(menu);
      const welcome = screen.getByRole("button", { name: "Welcome tour" });
      const item = screen.getByRole("button", { name: "Accounts tour" });
      expect(welcome.nextElementSibling).toBe(item);
      await user.click(item);
      expect(value.start).toHaveBeenCalledWith("accounts", {
        replay: true,
        returnTo: "menu",
      });
      expect(menu).toHaveAttribute("aria-expanded", "false");
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  test("every nav entry carries its welcome hook, once", async () => {
    showWith(api());
    await screen.findByRole("link", { name: "Dashboard" });
    const hooks = [...document.querySelectorAll("[data-tour]")].map((el) =>
      el.getAttribute("data-tour"),
    );
    expect(hooks).toEqual(
      expect.arrayContaining([
        "welcome.home",
        "welcome.expenses",
        "welcome.plan",
        "welcome.investments",
        "welcome.networth",
        "welcome.utilities",
        "welcome.notifications",
        "welcome.admin",
      ]),
    );
    expect(new Set(hooks).size).toBe(hooks.length);
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute(
      "data-tour",
      "welcome.admin",
    );
  });

  test("on a phone the menu button, bell and drawer entries carry the hooks, once each", async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = phone;
    try {
      showWith(api());
      const menu = await screen.findByRole("button", { name: "Menu" });
      expect(menu).toHaveAttribute("data-tour", "welcome.menu");
      const hooks = [...document.querySelectorAll("[data-tour]")].map((el) =>
        el.getAttribute("data-tour"),
      );
      expect(hooks).toContain("welcome.notifications");
      expect(hooks).toContain("welcome.home");
      expect(new Set(hooks).size).toBe(hooks.length);
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  test("the drawer slot exists only while the drawer is open and a tour runs", async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = phone;
    try {
      const value = api({ running: "welcome" });
      const view = showWith(value);
      const menu = await screen.findByRole("button", { name: "Menu" });
      // Closed drawer: no slot, so the tour draws in the page.
      expect(nav().querySelector("[data-tour-slot]")).toBeNull();
      await userEvent.setup().click(menu);
      const slot = nav().querySelector("[data-tour-slot]");
      expect(slot).not.toBeNull();
      expect(value.drawerSlot).toHaveBeenLastCalledWith(slot);
      await userEvent.setup().keyboard("{Escape}");
      expect(nav().querySelector("[data-tour-slot]")).toBeNull();
      expect(value.drawerSlot).toHaveBeenLastCalledWith(null);
      view.unmount();

      showWith(api());
      await userEvent
        .setup()
        .click(await screen.findByRole("button", { name: "Menu" }));
      expect(nav().querySelector("[data-tour-slot]")).toBeNull();
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  test("Layout hands the engine a way to open and close the phone drawer", async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = phone;
    try {
      const value = api();
      showWith(value);
      const menu = await screen.findByRole("button", { name: "Menu" });
      const [open, close] = (
        value.registerDrawer as ReturnType<typeof vi.fn>
      ).mock.calls.at(-1)!;
      act(() => open());
      expect(menu).toHaveAttribute("aria-expanded", "true");
      act(() => close());
      expect(menu).toHaveAttribute("aria-expanded", "false");
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });
});
