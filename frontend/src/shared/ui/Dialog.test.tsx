import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog } from "./Dialog";
import { TestProviders } from "@/test/providers";

function setup() {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Pick something">
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  return onClose;
}

test("the dialog is named by its own heading", () => {
  setup();
  // It used to be announced as an unnamed dialog.
  expect(
    screen.getByRole("dialog", { name: "Pick something" }),
  ).toBeInTheDocument();
});

test("the close button closes the dialog", async () => {
  const onClose = setup();
  await userEvent.setup().click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("clicking the backdrop closes it, clicking the content does not", async () => {
  const onClose = setup();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "inside" }));
  expect(onClose).not.toHaveBeenCalled();
  // A click on the <dialog> element itself can only be a click on its backdrop.
  await user.click(screen.getByRole("dialog"));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("selecting an input's text by dragging and releasing outside keeps the dialog open", () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Rename">
        <input aria-label="Name" defaultValue="Corner Bakery" />
      </Dialog>
    </TestProviders>,
  );
  const dialog = screen.getByRole("dialog");
  // Pressed in the field, dragged right to left past the dialog's edge, released on the
  // backdrop: the browser sends the click to the common ancestor, the <dialog> itself.
  fireEvent.pointerDown(screen.getByRole("textbox", { name: "Name" }));
  fireEvent.pointerUp(dialog);
  fireEvent.click(dialog);
  expect(onClose).not.toHaveBeenCalled();
});

test("a tap on the backdrop closes it", () => {
  const onClose = setup();
  const dialog = screen.getByRole("dialog");
  fireEvent.pointerDown(dialog, { pointerType: "touch" });
  fireEvent.pointerUp(dialog, { pointerType: "touch" });
  fireEvent.click(dialog);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("a press on the dialog's own scrollbar or border keeps it open; outside its box closes", () => {
  const onClose = setup();
  const dialog = screen.getByRole("dialog");
  // jsdom has no layout: give the dialog a box. Its scrollbar and border target the dialog
  // element just as the backdrop does; only the coordinates tell them apart.
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 200, y: 100, width: 640, height: 500 }),
  );
  const press = (clientX: number, clientY: number) => {
    fireEvent.pointerDown(dialog, { clientX, clientY });
    fireEvent.pointerUp(dialog, { clientX, clientY });
    fireEvent.click(dialog, { clientX, clientY });
  };
  press(835, 300); // the scrollbar
  press(200, 350); // the left border
  expect(onClose).not.toHaveBeenCalled();
  press(100, 300); // the backdrop
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("initialFocus puts focus on the given element after opening", () => {
  const ref = createRef<HTMLButtonElement>();
  render(
    <TestProviders>
      <Dialog open onClose={() => {}} title="T" initialFocus={ref}>
        <button type="button" ref={ref}>
          target
        </button>
      </Dialog>
    </TestProviders>,
  );
  expect(screen.getByRole("button", { name: "target" })).toHaveFocus();
});

test("closeDisabled disables the close button and ignores Escape and the backdrop", async () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Saving" closeDisabled>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  const user = userEvent.setup();
  expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
  await user.click(screen.getByRole("dialog"));
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog"), cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});

test("dismissOnBackdrop={false} ignores a backdrop press and release; Escape and the close button still close", async () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Waiting" dismissOnBackdrop={false}>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  const dialog = screen.getByRole("dialog");
  fireEvent.pointerDown(dialog);
  fireEvent.pointerUp(dialog);
  fireEvent.click(dialog);
  expect(onClose).not.toHaveBeenCalled();
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
  await userEvent.setup().click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("guardClose leaves Escape to the caller: onClose is asked, the dialog stays open", () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Review" guardClose>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  const dialog = screen.getByRole("dialog");
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(dialog).toHaveAttribute("open");
});

test("titleRef makes the heading focusable, for a dialog that moves focus to it", () => {
  const ref = createRef<HTMLHeadingElement>();
  render(
    <TestProviders>
      <Dialog open onClose={() => {}} title="Imported" titleRef={ref}>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  ref.current!.focus();
  expect(screen.getByRole("heading", { name: "Imported" })).toHaveFocus();
});

test("a guarded dialog the browser closes on its own comes back, and the caller is asked", () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Review" guardClose>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  const dialog = screen.getByRole("dialog");
  // A repeated Escape whose cancel couldn't be prevented: the element closes itself.
  dialog.removeAttribute("open");
  fireEvent(dialog, new Event("close"));
  expect(dialog).toHaveAttribute("open");
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("a saving dialog the browser closes on its own comes back without closing", () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Saving" closeDisabled>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  const dialog = screen.getByRole("dialog", { hidden: true });
  dialog.removeAttribute("open");
  fireEvent(dialog, new Event("close"));
  expect(dialog).toHaveAttribute("open");
  expect(onClose).not.toHaveBeenCalled();
});

test("a guarded dialog its caller closes stays closed", () => {
  const onClose = vi.fn();
  const { rerender } = render(
    <TestProviders>
      <Dialog open onClose={onClose} title="Review" guardClose>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  rerender(
    <TestProviders>
      <Dialog open={false} onClose={onClose} title="Review" guardClose>
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  expect(screen.getByRole("dialog", { hidden: true })).not.toHaveAttribute(
    "open",
  );
});
