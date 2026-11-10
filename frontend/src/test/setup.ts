import "@testing-library/jest-dom/vitest";
import { server } from "./server";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  // The guide panel's open state lives here; one test's open guide must not open the next's.
  sessionStorage.clear();
});
afterAll(() => server.close());

// jsdom implements <dialog>'s `open` attribute reflection but not the imperative
// showModal()/close() methods our Dialog component calls; polyfill them minimally so
// tests can drive dialogs open and closed the same way a browser would.
if (typeof HTMLDialogElement.prototype.showModal !== "function") {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
}
if (typeof HTMLDialogElement.prototype.close !== "function") {
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
}

// jsdom doesn't implement layout, so it has no scrollIntoView; components that scroll a
// newly-focused element into view (Tabs' roving tabindex, among others) need it to be a
// no-op rather than throw.
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = function () {};
}

// jsdom has no matchMedia. Default to a wide desktop so layouts render their desktop form;
// phone-layout tests replace window.matchMedia themselves.
if (typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) =>
    ({
      matches: /min-width/.test(query),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// jsdom decodes no image and has no canvas: every logo is the stored file as a mark, at once.
// InstrumentLogo.test.tsx sets other shapes through these mocks.
vi.mock("@/features/investments/logoShape", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/investments/logoShape")>();
  const asStored = (url: string) => ({
    kind: "mark" as const,
    light: false,
    src: url,
  });
  return {
    ...actual,
    cachedLogoShape: vi.fn(asStored),
    loadLogoShape: vi.fn(async (url: string) => asStored(url)),
  };
});
