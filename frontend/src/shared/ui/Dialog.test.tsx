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

test("onDismiss takes the close button and the backdrop; Escape still calls onClose", async () => {
  const onClose = vi.fn();
  const onDismiss = vi.fn();
  render(
    <TestProviders>
      <Dialog
        open
        onClose={onClose}
        onDismiss={onDismiss}
        title="Edit transaction"
      >
        <button type="button">inside</button>
      </Dialog>
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Close" }));
  await user.click(screen.getByRole("dialog"));
  expect(onDismiss).toHaveBeenCalledTimes(2);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(onClose).toHaveBeenCalled();
  expect(onDismiss).toHaveBeenCalledTimes(2);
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

test("headerActions sit just before the close button, which keeps the outer corner", () => {
  render(
    <TestProviders>
      <Dialog
        open
        onClose={() => {}}
        title="Corner Grocer"
        headerActions={<button type="button">Pen</button>}
      >
        <p>body</p>
      </Dialog>
    </TestProviders>,
  );
  const pen = screen.getByRole("button", { name: "Pen" });
  const close = screen.getByRole("button", { name: "Close" });
  expect(pen.compareDocumentPosition(close)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(pen.parentElement).toBe(close.parentElement);
});

function Hosted({
  hostClose,
  back,
  closeDisabled = false,
  withFocus = false,
  editing = true,
}: {
  hostClose: () => void;
  back: () => void;
  closeDisabled?: boolean;
  withFocus?: boolean;
  /** False shows the host's own view only, as RowViewDialog opens before ✏️ is pressed. */
  editing?: boolean;
}) {
  const ref = createRef<HTMLInputElement>();
  return (
    <TestProviders>
      <Dialog
        open
        onClose={hostClose}
        title="Corner Grocer"
        size="md"
        hosted={
          editing && (
            <Dialog
              open
              size="md"
              onClose={back}
              title="Edit transaction"
              closeDisabled={closeDisabled}
              initialFocus={withFocus ? ref : undefined}
            >
              <input aria-label="Description" ref={ref} />
            </Dialog>
          )
        }
      >
        <p>The view</p>
      </Dialog>
    </TestProviders>
  );
}

test("a Dialog inside a host opens no second <dialog> and hands its title to the host", () => {
  render(<Hosted hostClose={() => {}} back={() => {}} />);
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(
    screen.getByRole("dialog", { name: "Edit transaction" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Corner Grocer" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Description" })).toBeVisible();
  // The hosted content takes the place of the host's own children.
  expect(screen.queryByText("The view")).not.toBeInTheDocument();
});

test("Escape in a hosted Dialog calls its own onClose (back), not the host's", () => {
  const hostClose = vi.fn();
  const back = vi.fn();
  render(<Hosted hostClose={hostClose} back={back} />);
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog"), cancel);
  // The host stays open: Escape only steps back.
  expect(cancel.defaultPrevented).toBe(true);
  expect(back).toHaveBeenCalledTimes(1);
  expect(hostClose).not.toHaveBeenCalled();
});

test("the host's close button and backdrop close everything", async () => {
  const hostClose = vi.fn();
  const back = vi.fn();
  render(<Hosted hostClose={hostClose} back={back} />);
  await userEvent.setup().click(screen.getByRole("button", { name: "Close" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.pointerDown(dialog);
  fireEvent.pointerUp(dialog);
  fireEvent.click(dialog);
  expect(hostClose).toHaveBeenCalledTimes(2);
  expect(back).not.toHaveBeenCalled();
});

test("a hosted Dialog's closeDisabled holds the host's close button, Escape and backdrop", () => {
  const hostClose = vi.fn();
  const back = vi.fn();
  render(<Hosted hostClose={hostClose} back={back} closeDisabled />);
  expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
  const dialog = screen.getByRole("dialog");
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(true);
  fireEvent.pointerDown(dialog);
  fireEvent.pointerUp(dialog);
  fireEvent.click(dialog);
  expect(back).not.toHaveBeenCalled();
  expect(hostClose).not.toHaveBeenCalled();
});

test("a hosted Dialog's initialFocus is focused when it shows", () => {
  // As in the app: the host is already open on its view when the editor shows in it. A field
  // inside a <dialog> not yet open can't take focus (browsers, and jsdom from 30.1).
  const { rerender } = render(
    <Hosted hostClose={() => {}} back={() => {}} withFocus editing={false} />,
  );
  rerender(<Hosted hostClose={() => {}} back={() => {}} withFocus />);
  expect(screen.getByRole("textbox", { name: "Description" })).toHaveFocus();
});

test("a Dialog nested inside a hosted one opens its own <dialog>, as it does anywhere", () => {
  render(
    <TestProviders>
      <Dialog
        open
        onClose={() => {}}
        title="Corner Grocer"
        hosted={
          <Dialog open onClose={() => {}} title="Edit rule">
            <Dialog open onClose={() => {}} title="Delete rule?">
              <p>sure?</p>
            </Dialog>
          </Dialog>
        }
      >
        <p>The view</p>
      </Dialog>
    </TestProviders>,
  );
  expect(document.querySelectorAll("dialog")).toHaveLength(2);
  expect(
    screen.getByRole("dialog", { name: "Delete rule?" }),
  ).toBeInTheDocument();
});

test("with nothing hosted a dialog shows its children and own title, and Escape closes it", () => {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <Dialog open hosted={null} onClose={onClose} title="Corner Grocer">
        <p>body</p>
      </Dialog>
    </TestProviders>,
  );
  expect(screen.getByText("body")).toBeInTheDocument();
  expect(
    screen.getByRole("dialog", { name: "Corner Grocer" }),
  ).toBeInTheDocument();
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog"), cancel);
  expect(cancel.defaultPrevented).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("Escape in a dialog nested inside a hosted one closes that dialog only", () => {
  const hostClose = vi.fn();
  const back = vi.fn();
  const confirmClose = vi.fn();
  render(
    <TestProviders>
      <Dialog
        open
        onClose={hostClose}
        title="Corner Grocer"
        hosted={
          <Dialog open onClose={back} title="Edit rule">
            <Dialog open onClose={confirmClose} title="Delete rule?">
              <p>sure?</p>
            </Dialog>
          </Dialog>
        }
      >
        <p>The view</p>
      </Dialog>
    </TestProviders>,
  );
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog", { name: "Delete rule?" }), cancel);
  expect(cancel.defaultPrevented).toBe(false);
  expect(confirmClose).toHaveBeenCalledTimes(1);
  expect(back).not.toHaveBeenCalled();
  expect(hostClose).not.toHaveBeenCalled();
});

test("a long unbroken title wraps rather than pushing the header's buttons out", () => {
  render(
    <TestProviders>
      <Dialog
        open
        onClose={() => {}}
        title="PAYPAL*SOMETHINGVERYLONGWITHOUTSPACES"
      >
        <p>body</p>
      </Dialog>
    </TestProviders>,
  );
  expect(
    screen.getByRole("heading", {
      name: "PAYPAL*SOMETHINGVERYLONGWITHOUTSPACES",
    }),
  ).toHaveClass("min-w-0", "break-words");
});
