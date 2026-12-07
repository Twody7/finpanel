import { fireEvent, render } from "@testing-library/react";
import { TourOverlay } from "./TourOverlay";

const hole = { top: 100, left: 200, width: 120, height: 40, radius: 14 };

function panes(container: HTMLElement) {
  const get = (name: string) =>
    container.querySelector<HTMLElement>(`[data-pane="${name}"]`)!;
  return {
    root: container.firstElementChild as HTMLElement,
    top: get("top"),
    bottom: get("bottom"),
    left: get("left"),
    right: get("right"),
    hole: get("hole"),
  };
}

test("a fixed layer above the page, under the card", () => {
  const { container } = render(
    <TourOverlay hole={hole} clickThrough={false} ring={false} />,
  );
  const { root } = panes(container);
  expect(root).toHaveClass("fixed", "inset-0", "z-[70]");
  expect(root).toHaveAttribute("aria-hidden", "true");
});

test("four panes cover everything around the hole and take the pointer", () => {
  const { container } = render(
    <TourOverlay hole={hole} clickThrough={false} ring={false} />,
  );
  const { root, top, bottom, left, right } = panes(container);
  // The layer itself lets the pointer through; its panes take it.
  expect(root).toHaveClass("pointer-events-none");
  for (const pane of [top, bottom, left, right]) {
    expect(pane).toHaveClass("pointer-events-auto");
  }
  expect(top.style).toMatchObject({ top: "0px", height: "100px" });
  expect(bottom.style).toMatchObject({ top: "140px", bottom: "0px" });
  expect(left.style).toMatchObject({
    top: "100px",
    height: "40px",
    left: "0px",
    width: "200px",
  });
  expect(right.style).toMatchObject({
    top: "100px",
    height: "40px",
    left: "320px",
    right: "0px",
  });
});

test("the grey is drawn around a rounded cut-out in the dialog backdrop's colour", () => {
  const { container } = render(
    <TourOverlay hole={hole} clickThrough={false} ring={false} />,
  );
  const { hole: cut } = panes(container);
  expect(cut.style).toMatchObject({
    top: "100px",
    left: "200px",
    width: "120px",
    height: "40px",
    borderRadius: "14px",
  });
  // Dark mode darkens with the page's own background: the navy barely shows there.
  expect(cut).toHaveClass("shadow-brand-navy/50", "dark:shadow-background/80");
});

test("a click on the grey does nothing and reaches nothing under it", () => {
  const under = vi.fn();
  const { container } = render(
    <>
      <button type="button" onClick={under}>
        under
      </button>
      <TourOverlay hole={hole} clickThrough={false} ring={false} />
    </>,
  );
  const { top, hole: cut } = panes(container);
  // The press keeps focus where it was (on the card), and goes no further.
  expect(fireEvent.mouseDown(top)).toBe(false);
  fireEvent.click(top);
  expect(under).not.toHaveBeenCalled();
  // A look-only step's cut-out takes the pointer too.
  expect(cut).toHaveClass("pointer-events-auto");
  expect(fireEvent.mouseDown(cut)).toBe(false);
});

test("on a click step the hole lets the pointer through to the control under it", () => {
  const { container } = render(<TourOverlay hole={hole} clickThrough ring />);
  const { hole: cut, top } = panes(container);
  expect(cut).toHaveClass("pointer-events-none");
  expect(cut).not.toHaveClass("pointer-events-auto");
  // The grey around it still takes it.
  expect(top).toHaveClass("pointer-events-auto");
});

test("the ring shows on click steps only", () => {
  const { container, rerender } = render(
    <TourOverlay hole={hole} clickThrough ring />,
  );
  const ring = () => container.querySelector('[data-pane="ring"]');
  expect(ring()).toHaveClass(
    "border-2",
    "border-primary",
    "pointer-events-none",
  );
  rerender(<TourOverlay hole={hole} clickThrough={false} ring={false} />);
  expect(ring()).toBeNull();
});

test("the hole glides between steps, and jumps under reduced motion", () => {
  const { container } = render(
    <TourOverlay hole={hole} clickThrough={false} ring={false} />,
  );
  const { hole: cut, left } = panes(container);
  for (const el of [cut, left]) {
    expect(el).toHaveClass(
      "duration-normal",
      "ease-emphasized",
      "motion-reduce:transition-none",
    );
  }
});

test("no hole: one grey pane over everything", () => {
  const { container } = render(
    <TourOverlay hole={null} clickThrough={false} ring={false} />,
  );
  const root = container.firstElementChild as HTMLElement;
  expect(root).toHaveClass(
    "fixed",
    "inset-0",
    "z-[70]",
    "bg-brand-navy/50",
    "dark:bg-background/80",
    "pointer-events-auto",
  );
  expect(root.querySelector("[data-pane]")).toBeNull();
  expect(fireEvent.mouseDown(root)).toBe(false);
});

test("a hole partly above the window leaves no negative pane", () => {
  const { container } = render(
    <TourOverlay
      hole={{ ...hole, top: -20 }}
      clickThrough={false}
      ring={false}
    />,
  );
  expect(panes(container).top.style.height).toBe("0px");
});
