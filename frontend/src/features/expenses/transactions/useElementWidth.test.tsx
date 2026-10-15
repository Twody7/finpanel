import { act, render } from "@testing-library/react";
import { useElementWidth } from "./useElementWidth";

type Callback = (entries: { contentRect: { width: number } }[]) => void;
let observers: { callback: Callback; observed: Element[]; gone: boolean }[];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entry: (typeof observers)[number];
      constructor(callback: Callback) {
        this.entry = { callback, observed: [], gone: false };
        observers.push(this.entry);
      }
      observe(el: Element) {
        this.entry.observed.push(el);
      }
      disconnect() {
        this.entry.gone = true;
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

let renders = 0;
function Probe() {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  renders += 1;
  return (
    <div ref={ref} data-testid="probe">
      {width ?? "none"}
    </div>
  );
}

test("reads the width on mount, follows resizes, and stops observing on unmount", () => {
  renders = 0;
  const { getByTestId, unmount } = render(<Probe />);
  // jsdom lays nothing out: the first read is 0.
  expect(getByTestId("probe")).toHaveTextContent("0");
  expect(observers).toHaveLength(1);
  expect(observers[0]!.observed).toEqual([getByTestId("probe")]);

  act(() => observers[0]!.callback([{ contentRect: { width: 1400 } }]));
  expect(getByTestId("probe")).toHaveTextContent("1400");

  // The same width again re-renders nothing: no loop.
  const before = renders;
  act(() => observers[0]!.callback([{ contentRect: { width: 1400 } }]));
  expect(renders).toBe(before);

  unmount();
  expect(observers[0]!.gone).toBe(true);
});
