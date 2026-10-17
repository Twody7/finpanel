import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useBackdropDismiss } from "./backdropDismiss";

// jsdom does no hit-testing, so these tests fire each event at the element a real browser
// would target. In a browser a press inside and a release outside sends `click` to the
// nearest common ancestor: for a <dialog>, the dialog element itself, which is also where a
// click on its ::backdrop lands.
function Surface({
  onDismiss,
  outsideBox = false,
}: {
  onDismiss: () => void;
  outsideBox?: boolean;
}) {
  const dismiss = useBackdropDismiss(onDismiss, { outsideBox });
  return (
    <div data-testid="backdrop" {...dismiss}>
      <input aria-label="Name" defaultValue="Corner Bakery" />
    </div>
  );
}

function setup() {
  const onDismiss = vi.fn();
  render(<Surface onDismiss={onDismiss} />);
  return {
    onDismiss,
    backdrop: screen.getByTestId("backdrop"),
    input: screen.getByRole("textbox", { name: "Name" }),
  };
}

test("a press and a release both on the backdrop dismiss", async () => {
  const { onDismiss, backdrop } = setup();
  await userEvent.setup().click(backdrop);
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

test("a tap on the backdrop dismisses", () => {
  const { onDismiss, backdrop } = setup();
  fireEvent.pointerDown(backdrop, { pointerType: "touch" });
  fireEvent.pointerUp(backdrop, { pointerType: "touch" });
  fireEvent.click(backdrop);
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

test("selecting text by dragging out of an input and releasing on the backdrop does not dismiss", () => {
  const { onDismiss, backdrop, input } = setup();
  fireEvent.pointerDown(input);
  fireEvent.pointerUp(backdrop);
  fireEvent.click(backdrop);
  expect(onDismiss).not.toHaveBeenCalled();
});

test("a press on the backdrop released inside does not dismiss", () => {
  const { onDismiss, backdrop, input } = setup();
  fireEvent.pointerDown(backdrop);
  fireEvent.pointerUp(input);
  // The click goes to the common ancestor: the backdrop element.
  fireEvent.click(backdrop);
  expect(onDismiss).not.toHaveBeenCalled();
});

test("a click with no press before it does not dismiss", () => {
  const { onDismiss, backdrop } = setup();
  fireEvent.click(backdrop);
  expect(onDismiss).not.toHaveBeenCalled();
});

test("after a drag that did not dismiss, a real backdrop click still does", async () => {
  const { onDismiss, backdrop, input } = setup();
  fireEvent.pointerDown(input);
  fireEvent.pointerUp(backdrop);
  fireEvent.click(backdrop);
  await userEvent.setup().click(backdrop);
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

test("a press on the backdrop does not leave a later inside drag able to dismiss", () => {
  const { onDismiss, backdrop, input } = setup();
  // Pressed on the backdrop, then the pointer was lost (no click: e.g. a cancelled touch).
  fireEvent.pointerDown(backdrop);
  fireEvent.pointerCancel(backdrop);
  fireEvent.pointerDown(input);
  fireEvent.pointerUp(backdrop);
  fireEvent.click(backdrop);
  expect(onDismiss).not.toHaveBeenCalled();
});

// A <dialog>'s own scrollbar and border also target the dialog element: with `outsideBox`
// only a point outside its box counts as the backdrop. jsdom has no layout, so the box is set.
function boxed() {
  const onDismiss = vi.fn();
  render(<Surface onDismiss={onDismiss} outsideBox />);
  const box = screen.getByTestId("backdrop");
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 100, y: 100, width: 400, height: 300 }),
  );
  const press = (clientX: number, clientY: number) => {
    fireEvent.pointerDown(box, { clientX, clientY });
    fireEvent.pointerUp(box, { clientX, clientY });
    fireEvent.click(box, { clientX, clientY });
  };
  return { onDismiss, press };
}

test("with outsideBox, a press on the surface's own scrollbar or border does not dismiss", () => {
  const { onDismiss, press } = boxed();
  press(495, 250); // the scrollbar, at the right edge of the box
  press(100, 100); // the top-left corner of the border
  expect(onDismiss).not.toHaveBeenCalled();
});

test("with outsideBox, a press outside the box still dismisses", () => {
  const { onDismiss, press } = boxed();
  press(40, 250);
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

test("with outsideBox, a press on the scrollbar dragged out and released outside does not dismiss", () => {
  const { onDismiss } = boxed();
  const box = screen.getByTestId("backdrop");
  fireEvent.pointerDown(box, { clientX: 495, clientY: 250 });
  fireEvent.pointerUp(box, { clientX: 40, clientY: 250 });
  fireEvent.click(box, { clientX: 40, clientY: 250 });
  expect(onDismiss).not.toHaveBeenCalled();
});
