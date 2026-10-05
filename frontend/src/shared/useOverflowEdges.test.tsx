import { act, render, screen } from "@testing-library/react";
import { ScrollRegion } from "./ui/ScrollRegion";

type Observer = { cb: () => void; observed: Element[] };
let observers: Observer[] = [];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      o: Observer;
      constructor(cb: () => void) {
        this.o = { cb, observed: [] };
        observers.push(this.o);
      }
      observe(el: Element) {
        this.o.observed.push(el);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function size(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, "scrollWidth", {
    configurable: true,
    value: scrollWidth,
  });
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    value: clientWidth,
  });
}

function setup(hint?: string) {
  render(
    <ScrollRegion label="Sheet X" hint={hint}>
      <table>
        <tbody>
          <tr>
            <td>x</td>
          </tr>
        </tbody>
      </table>
    </ScrollRegion>,
  );
  return screen.getByRole("region", { name: "Sheet X" });
}

const fade = (region: HTMLElement) =>
  region.parentElement!.querySelector<HTMLElement>("[data-edge-fade]")!;

test("the fade shows while there is more to the right and goes at the far end", () => {
  const region = setup("Scroll sideways");
  size(region, 1000, 400);
  act(() => observers.forEach((o) => o.cb()));
  expect(fade(region)).toHaveClass("opacity-100");
  region.scrollLeft = 600;
  act(() => {
    region.dispatchEvent(new Event("scroll"));
  });
  expect(fade(region)).toHaveClass("opacity-0");
});

test("the hint shows only while the region overflows, and the region is described by it", () => {
  const region = setup("Scroll sideways");
  expect(screen.queryByText("Scroll sideways")).not.toBeInTheDocument();
  size(region, 1000, 400);
  act(() => observers.forEach((o) => o.cb()));
  const hint = screen.getByText("Scroll sideways");
  expect(region).toHaveAccessibleDescription("Scroll sideways");
  expect(hint).toBeVisible();
  size(region, 400, 400);
  act(() => observers.forEach((o) => o.cb()));
  expect(screen.queryByText("Scroll sideways")).not.toBeInTheDocument();
  expect(region).not.toHaveAttribute("aria-describedby");
});

test("the table inside is observed too, so a width change is noticed", () => {
  const region = setup();
  expect(observers[0]?.observed).toContain(region);
  expect(observers[0]?.observed).toContain(region.firstElementChild);
});
