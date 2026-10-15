import { render, screen } from "@testing-library/react";
import { ContentWidthProvider, useContentAtLeast } from "./contentWidth";

const realMatchMedia = window.matchMedia;
const realRect = HTMLElement.prototype.getBoundingClientRect;

/** jsdom lays nothing out: give the measured <main> a width. */
function mainWidth(px: number) {
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { width: this.tagName === "MAIN" ? px : 0 } as DOMRect;
  };
}

function viewport(wide: boolean) {
  window.matchMedia = (query: string) =>
    ({
      matches: wide,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
}

afterEach(() => {
  window.matchMedia = realMatchMedia;
  HTMLElement.prototype.getBoundingClientRect = realRect;
});

function Probe() {
  const wide = useContentAtLeast(49, "(min-width: 1024px)");
  return <p>{wide ? "table" : "list"}</p>;
}

const inShell = () =>
  render(
    <ContentWidthProvider>
      {(ref) => (
        <main ref={ref}>
          <Probe />
        </main>
      )}
    </ContentWidthProvider>,
  );

test("a wide window with a narrow page column (guide docked, sidebar pinned) gets the narrow layout", () => {
  viewport(true);
  mainWidth(432);
  inShell();
  expect(screen.getByText("list")).toBeInTheDocument();
});

test("a page column wide enough gets the wide layout", () => {
  viewport(true);
  mainWidth(49 * 16);
  inShell();
  expect(screen.getByText("table")).toBeInTheDocument();
});

test("unmeasured (outside the shell, or no layout) it follows the viewport", () => {
  viewport(true);
  render(<Probe />);
  expect(screen.getByText("table")).toBeInTheDocument();
});

test("a column measured as 0 (nothing laid out) also follows the viewport", () => {
  viewport(true);
  mainWidth(0);
  inShell();
  expect(screen.getByText("table")).toBeInTheDocument();
});
