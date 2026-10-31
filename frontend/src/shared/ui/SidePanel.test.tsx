import { StrictMode, useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { Dialog } from "./Dialog";
import { SidePanel } from "./SidePanel";

const realMatchMedia = window.matchMedia;

/** The viewport the panel sees: from 1024px it docks, below that it is a sheet. */
let wideNow = true;
const mediaListeners = new Set<() => void>();
function viewport(wide: boolean) {
  wideNow = wide;
  window.matchMedia = (query: string) =>
    ({
      matches: /min-width: ?1024px/.test(query) ? wideNow : true,
      media: query,
      onchange: null,
      addEventListener: (_: string, l: () => void) => mediaListeners.add(l),
      removeEventListener: (_: string, l: () => void) =>
        mediaListeners.delete(l),
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}

/** The window crosses 1024px (a resize, a tablet turned round). */
function resizeTo(wide: boolean) {
  act(() => {
    wideNow = wide;
    mediaListeners.forEach((l) => l());
  });
}

afterEach(() => {
  window.matchMedia = realMatchMedia;
  mediaListeners.clear();
});

const toasts = () => document.querySelector("[data-toasts]") as HTMLElement;

/** A page with a form and the button that opens the panel, as a person would use it. */
function Page({
  fallback,
  nested,
  stateful,
}: {
  fallback?: () => HTMLElement | null;
  nested?: boolean;
  stateful?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState(true);
  const [inner, setInner] = useState(false);
  return (
    <>
      <form aria-label="Application">
        <label>
          Application ID
          <input />
        </label>
      </form>
      {opener && (
        <button type="button" onClick={() => setOpen(true)}>
          Open the guide
        </button>
      )}
      <button type="button" data-fallback onClick={() => setOpener(false)}>
        Remove the opener
      </button>
      <SidePanel
        open={open}
        onClose={() => setOpen(false)}
        title="Set up Enable Banking"
        closeLabel="Close the guide"
        subtitle="Test banks (Sandbox)"
        footer={<button type="button">Next step</button>}
        returnFocusTo={fallback}
      >
        <p>Step one</p>
        {stateful && <Draft />}
        {nested && (
          <>
            <button type="button" onClick={() => setInner(true)}>
              Enlarge
            </button>
            <Dialog open={inner} onClose={() => setInner(false)} title="Big">
              <p>Picture</p>
            </Dialog>
          </>
        )}
      </SidePanel>
    </>
  );
}

/** Something in the panel that holds its own state: what a person typed. */
function Draft() {
  const [text, setText] = useState("");
  return (
    <label>
      Privacy policy link
      <input value={text} onChange={(e) => setText(e.target.value)} />
    </label>
  );
}

const renderPage = (props: Parameters<typeof Page>[0] = {}) =>
  render(
    <StrictMode>
      <TestProviders>
        <Page {...props} />
      </TestProviders>
    </StrictMode>,
  );

describe("docked, from 1024px", () => {
  beforeEach(() => viewport(true));

  test("it is a complementary landmark beside the page, which stays usable", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Open the guide" }));

    const panel = screen.getByRole("complementary", {
      name: "Set up Enable Banking",
    });
    expect(within(panel).getByText("Test banks (Sandbox)")).toBeInTheDocument();
    expect(within(panel).getByText("Step one")).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Next step" }),
    ).toBeInTheDocument();
    // Not a modal: nothing is a dialog, and the page's form is neither inert nor out of reach.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const field = screen.getByRole("textbox", { name: "Application ID" });
    expect(field.closest("[inert]")).toBeNull();
    field.focus();
    expect(field).toHaveFocus();
  });

  test("opening puts focus in the panel; Esc inside closes it and focus goes back to the opener", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = screen.getByRole("button", { name: "Open the guide" });
    await user.click(opener);
    expect(
      screen.getByRole("button", { name: "Close the guide" }),
    ).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  test("opening from far down the page doesn't scroll the page to the panel", async () => {
    // The docked panel is sticky at the top of the page's flow: a plain focus() on its close
    // button makes the browser scroll the page up to it, away from the card that opened it.
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Open the guide" }));
    const close = screen.getByRole("button", { name: "Close the guide" });
    const calls = focus.mock.contexts
      .map((el, i) => [el, focus.mock.calls[i]?.[0]] as const)
      .filter(([el]) => el === close);
    expect(calls.length).toBeGreaterThan(0);
    for (const [, options] of calls)
      expect(options).toEqual({ preventScroll: true });
    focus.mockRestore();
  });

  test("the close button closes it and focus goes back to the opener", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = screen.getByRole("button", { name: "Open the guide" });
    await user.click(opener);
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  test("Esc on the page, outside the panel, leaves it open", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Open the guide" }));
    await user.click(screen.getByRole("textbox", { name: "Application ID" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("complementary")).toBeInTheDocument();
  });

  test("Esc in a dialog opened from the panel closes only that dialog", async () => {
    const user = userEvent.setup();
    renderPage({ nested: true });
    await user.click(screen.getByRole("button", { name: "Open the guide" }));
    await user.click(screen.getByRole("button", { name: "Enlarge" }));
    const inner = screen.getByRole("dialog", { name: "Big" });
    fireEvent.keyDown(within(inner).getByRole("button", { name: "Close" }), {
      key: "Escape",
    });
    expect(screen.getByRole("complementary")).toBeInTheDocument();
  });

  test("when the opener is gone, focus goes to the fallback", async () => {
    const user = userEvent.setup();
    renderPage({
      fallback: () => document.querySelector<HTMLElement>("[data-fallback]"),
    });
    await user.click(screen.getByRole("button", { name: "Open the guide" }));
    await user.click(screen.getByRole("button", { name: "Remove the opener" }));
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(
      screen.getByRole("button", { name: "Remove the opener" }),
    ).toHaveFocus();
  });

  test("the toasts stay on the page, moved clear of the panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Open the guide" }));
    expect(screen.getByRole("complementary")).not.toContainElement(toasts());
    expect(document.body).toContainElement(toasts());
    // The toast stack's right edge follows this, so it never covers the panel's footer.
    expect(
      document.documentElement.style.getPropertyValue("--side-panel-w"),
    ).not.toBe("");

    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(
      document.documentElement.style.getPropertyValue("--side-panel-w"),
    ).toBe("");
  });
});

describe("a full-screen sheet below 1024px", () => {
  beforeEach(() => viewport(false));

  test("it is a modal dialog, and the toasts render inside it", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Open the guide" }));

    const sheet = screen.getByRole("dialog", { name: "Set up Enable Banking" });
    expect(sheet.tagName).toBe("DIALOG");
    expect(sheet).toHaveAttribute("open");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(sheet).toContainElement(toasts());
    expect(
      within(sheet).getByRole("button", { name: "Close the guide" }),
    ).toHaveFocus();
  });

  test("Esc closes it, the toasts come back out, and focus goes back to the opener", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = screen.getByRole("button", { name: "Open the guide" });
    await user.click(opener);
    const sheet = screen.getByRole("dialog");
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(sheet, cancel);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body).toContainElement(toasts());
    expect(opener).toHaveFocus();
  });

  test("the close button closes it", async () => {
    const user = userEvent.setup();
    renderPage();
    const opener = screen.getByRole("button", { name: "Open the guide" });
    await user.click(opener);
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});

describe("crossing 1024px while open", () => {
  // As Chromium does: showModal() focuses the dialog itself when it holds nothing focusable
  // yet (the contents move in after it opens). jsdom's polyfill moves no focus at all.
  const polyfill = HTMLDialogElement.prototype.showModal;
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      polyfill.call(this);
      if (!this.querySelector("button, input")) {
        this.tabIndex = -1;
        this.focus();
      }
    };
  });
  afterEach(() => {
    HTMLDialogElement.prototype.showModal = polyfill;
  });

  test("the panel's contents keep their state and the focus, both ways", async () => {
    viewport(true);
    const user = userEvent.setup();
    renderPage({ stateful: true });
    await user.click(screen.getByRole("button", { name: "Open the guide" }));
    const field = screen.getByRole("textbox", { name: "Privacy policy link" });
    await user.type(field, "https://gist");

    resizeTo(false);
    const sheet = screen.getByRole("dialog", { name: "Set up Enable Banking" });
    // The same element, moved: nothing remounted.
    expect(sheet).toContainElement(field);
    expect(field).toHaveValue("https://gist");
    expect(field).toHaveFocus();
    expect(sheet).toContainElement(toasts());

    resizeTo(true);
    const panel = screen.getByRole("complementary", {
      name: "Set up Enable Banking",
    });
    expect(panel).toContainElement(field);
    expect(field).toHaveValue("https://gist");
    expect(field).toHaveFocus();
    expect(document.body).toContainElement(toasts());
    expect(panel).not.toContainElement(toasts());
  });

  test("the panel's body keeps its scroll position, both ways", async () => {
    // jsdom keeps no scroll: model a browser's, which a node loses when it is moved.
    const scrolled = new WeakMap<Element, number>();
    const desc = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollTop",
    );
    Object.defineProperty(Element.prototype, "scrollTop", {
      configurable: true,
      get(this: Element) {
        return scrolled.get(this) ?? 0;
      },
      set(this: Element, v: number) {
        scrolled.set(this, v);
      },
    });
    const append = Node.prototype.appendChild;
    Node.prototype.appendChild = function <T extends Node>(
      this: Node,
      node: T,
    ) {
      if (node instanceof Element)
        [node, ...node.querySelectorAll("*")].forEach((el) =>
          scrolled.delete(el),
        );
      return append.call(this, node) as T;
    };
    try {
      viewport(true);
      const user = userEvent.setup();
      renderPage();
      await user.click(screen.getByRole("button", { name: "Open the guide" }));
      const body = screen.getByText("Step one").parentElement!;
      body.scrollTop = 200;
      fireEvent.scroll(body);

      resizeTo(false);
      expect(screen.getByRole("dialog")).toContainElement(body);
      expect(body.scrollTop).toBe(200);

      resizeTo(true);
      expect(screen.getByRole("complementary")).toContainElement(body);
      expect(body.scrollTop).toBe(200);
    } finally {
      Node.prototype.appendChild = append;
      if (desc) Object.defineProperty(Element.prototype, "scrollTop", desc);
      else delete (Element.prototype as { scrollTop?: number }).scrollTop;
    }
  });
});

test("as a sheet, Esc in a dialog opened from it closes only that dialog", async () => {
  viewport(false);
  const user = userEvent.setup();
  renderPage({ nested: true });
  await user.click(screen.getByRole("button", { name: "Open the guide" }));
  await user.click(screen.getByRole("button", { name: "Enlarge" }));
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog", { name: "Big" }), cancel);
  expect(screen.queryByRole("dialog", { name: "Big" })).not.toBeInTheDocument();
  expect(
    screen.getByRole("dialog", { name: "Set up Enable Banking" }),
  ).toBeInTheDocument();
});

test("docked, a modal opened over the page keeps its toasts in the window's corner", async () => {
  viewport(true);
  const user = userEvent.setup();
  renderPage({ nested: true });
  await user.click(screen.getByRole("button", { name: "Open the guide" }));
  const stack = () =>
    document.querySelector("[data-toast-stack]") as HTMLElement;
  expect(stack().className).toContain("--side-panel-w");

  await user.click(screen.getByRole("button", { name: "Enlarge" }));
  // The modal covers the whole window, panel included: no room to keep clear of.
  expect(screen.getByRole("dialog", { name: "Big" })).toContainElement(
    toasts(),
  );
  expect(stack().className).not.toContain("--side-panel-w");
  expect(stack()).toHaveClass("sm:right-6");
});
