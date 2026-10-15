import { StrictMode, useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog } from "./Dialog";
import { ToastProvider, useToast } from "./Toast";

function Pusher({ keys }: { keys: (string | undefined)[] }) {
  const toast = useToast();
  return (
    <button
      onClick={() =>
        keys.forEach((key) =>
          toast.push({ kind: "success", message: "Saved", dedupeKey: key }),
        )
      }
    >
      go
    </button>
  );
}

const show = async (keys: (string | undefined)[]) => {
  render(
    <ToastProvider>
      <Pusher keys={keys} />
    </ToastProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "go" }));
};

test("identical toasts collapse into one", async () => {
  await show([undefined, undefined]);
  expect(screen.getAllByText("Saved")).toHaveLength(1);
});

test("toasts with different keys are both kept", async () => {
  await show(["a", "b"]);
  expect(screen.getAllByText("Saved")).toHaveLength(2);
});

// --- Inside an open modal -------------------------------------------------------------------
// showModal() makes everything outside the dialog inert: a toast left at the end of the page
// could be neither clicked nor focused. jsdom has no inertness, so these check where it is.

function Raise({ message, onUndo }: { message: string; onUndo?: () => void }) {
  const toast = useToast();
  return (
    <button
      type="button"
      onClick={() =>
        toast.push({
          kind: "success",
          message,
          action: onUndo ? { label: "Undo", onClick: onUndo } : undefined,
        })
      }
    >
      {`raise ${message}`}
    </button>
  );
}

function Screen({ outer, inner }: { outer: boolean; inner: boolean }) {
  return (
    <ToastProvider>
      <Raise message="Outside" />
      <Dialog open={outer} onClose={() => {}} title="Outer">
        <Raise message="Outer change" onUndo={undoOuter} />
        <Dialog open={inner} onClose={() => {}} title="Inner">
          <Raise message="Inner change" />
        </Dialog>
      </Dialog>
    </ToastProvider>
  );
}
const undoOuter = vi.fn();

const toastOf = (text: string) => screen.getByText(text).closest("div")!;

test("with no dialog open, the toasts sit outside any dialog", async () => {
  render(<Screen outer={false} inner={false} />);
  await userEvent.click(screen.getByRole("button", { name: "raise Outside" }));
  expect(toastOf("Outside").closest("dialog")).toBeNull();
});

test("a toast raised in an open dialog renders inside it, and its action works", async () => {
  undoOuter.mockClear();
  render(<Screen outer inner={false} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "raise Outer change" }));
  const dialog = screen.getByRole("dialog", { name: "Outer" });
  expect(dialog).toContainElement(toastOf("Outer change"));
  await user.click(within(dialog).getByRole("button", { name: "Undo" }));
  expect(undoOuter).toHaveBeenCalledTimes(1);
});

test("the toasts follow the innermost dialog, and come back out as each closes", async () => {
  // Opened in turn, as a confirm step opens over its dialog: the top layer's order.
  const { rerender } = render(<Screen outer inner={false} />);
  rerender(<Screen outer inner />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "raise Inner change" }));
  const toast = toastOf("Inner change");
  const outer = screen.getByRole("dialog", { name: "Outer" });
  const inner = screen.getByRole("dialog", { name: "Inner" });
  expect(inner).toContainElement(toast);

  rerender(<Screen outer inner={false} />);
  // The same toast, still showing: only its place changed.
  expect(toastOf("Inner change")).toBe(toast);
  expect(inner).not.toContainElement(toast);
  expect(outer).toContainElement(toast);

  rerender(<Screen outer={false} inner={false} />);
  expect(toastOf("Inner change")).toBe(toast);
  expect(toast.closest("dialog")).toBeNull();
  expect(document.body).toContainElement(toast);
});

test("a dialog that unmounts while open hands the toasts back to the page", async () => {
  function Gone({ show }: { show: boolean }) {
    return (
      <ToastProvider>
        {show && (
          <Dialog open onClose={() => {}} title="Brief">
            <Raise message="Brief change" />
          </Dialog>
        )}
      </ToastProvider>
    );
  }
  const { rerender } = render(<Gone show />);
  await userEvent.click(
    screen.getByRole("button", { name: "raise Brief change" }),
  );
  const toast = toastOf("Brief change");
  rerender(<Gone show={false} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(toastOf("Brief change")).toBe(toast);
  expect(document.body).toContainElement(toast);
});

// --- Under StrictMode, as the app runs in development -------------------------------------
// StrictMode mounts, unmounts and re-mounts every effect once: a dialog that mounts open must
// still hand its slot to the toasts after that.

test("under StrictMode, a dialog mounted open holds the toasts", async () => {
  render(
    <StrictMode>
      <Screen outer inner={false} />
    </StrictMode>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "raise Outer change" }),
  );
  expect(screen.getByRole("dialog", { name: "Outer" })).toContainElement(
    toastOf("Outer change"),
  );
});

test("under StrictMode, a dialog opened later holds the toasts, and gives them back on close", async () => {
  const { rerender } = render(
    <StrictMode>
      <Screen outer={false} inner={false} />
    </StrictMode>,
  );
  rerender(
    <StrictMode>
      <Screen outer inner={false} />
    </StrictMode>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "raise Outer change" }),
  );
  const toast = toastOf("Outer change");
  expect(screen.getByRole("dialog", { name: "Outer" })).toContainElement(toast);
  rerender(
    <StrictMode>
      <Screen outer={false} inner={false} />
    </StrictMode>,
  );
  expect(toast.closest("dialog")).toBeNull();
  expect(document.body).toContainElement(toast);
});

test("closing a dialog with Escape gives the toasts back to the page", async () => {
  function Escapable() {
    const [open, setOpen] = useState(true);
    return (
      <ToastProvider>
        <Dialog open={open} onClose={() => setOpen(false)} title="Esc">
          <Raise message="Esc change" />
        </Dialog>
      </ToastProvider>
    );
  }
  render(
    <StrictMode>
      <Escapable />
    </StrictMode>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "raise Esc change" }));
  const toast = toastOf("Esc change");
  expect(toast.closest("dialog")).not.toBeNull();
  fireEvent(screen.getByRole("dialog"), new Event("cancel"));
  expect(toast.closest("dialog")).toBeNull();
  expect(document.body).toContainElement(toast);
});

test("the dialog's own close event gives the toasts back, before its owner closes it", async () => {
  // The owner here ignores onClose, so the dialog stays open as far as React knows: only the
  // close event's release can move the stack (as the browser's Escape close does, before
  // the owner's re-render).
  render(
    <ToastProvider>
      <Dialog open onClose={() => {}} title="Stays">
        <Raise message="Stays change" />
      </Dialog>
    </ToastProvider>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "raise Stays change" }),
  );
  const toast = toastOf("Stays change");
  expect(toast.closest("dialog")).not.toBeNull();
  fireEvent(screen.getByRole("dialog"), new Event("close"));
  expect(toast.closest("dialog")).toBeNull();
  expect(document.body).toContainElement(toast);
});

test("a toast's entrance plays once, not again when the stack moves", async () => {
  const { rerender } = render(<Screen outer inner={false} />);
  await userEvent.click(
    screen.getByRole("button", { name: "raise Outer change" }),
  );
  const toast = toastOf("Outer change");
  expect(toast).toHaveClass("animate-toast-in");
  // jsdom has no AnimationEvent, so React listens for the prefixed name there.
  fireEvent(toast, new Event("webkitAnimationEnd", { bubbles: true }));
  expect(toast).not.toHaveClass("animate-toast-in");
  rerender(<Screen outer={false} inner={false} />);
  expect(toastOf("Outer change")).not.toHaveClass("animate-toast-in");
});

test("a toast that has the focus keeps it when its dialog closes, and still times out once left", async () => {
  vi.useFakeTimers();
  try {
    const { rerender } = render(<Screen outer inner={false} />);
    rerender(<Screen outer inner />);
    // Raised from the outer dialog while the inner one is open: it shows in the inner one.
    fireEvent.click(screen.getByRole("button", { name: "raise Outer change" }));
    const undo = within(toastOf("Outer change")).getByRole("button", {
      name: "Undo",
    });
    expect(screen.getByRole("dialog", { name: "Inner" })).toContainElement(
      undo,
    );
    undo.focus();

    rerender(<Screen outer inner={false} />);
    // Moved into the outer dialog with the stack, the same control still has the focus,
    // and the toast stays while it does.
    expect(screen.getByRole("dialog", { name: "Outer" })).toContainElement(
      undo,
    );
    expect(undo).toHaveFocus();
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.getByText("Outer change")).toBeInTheDocument();

    // Leaving it lets the rest of its time run out.
    act(() => screen.getByRole("button", { name: "raise Outside" }).focus());
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.queryByText("Outer change")).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("a toast's actions are bordered buttons on their own line under the message", async () => {
  const undo = vi.fn();
  function Both() {
    const toast = useToast();
    return (
      <button
        type="button"
        onClick={() =>
          toast.push({
            kind: "success",
            message: "Categorised",
            action: { label: "Undo", onClick: undo },
            secondaryAction: { label: "Create rule", onClick: () => {} },
          })
        }
      >
        raise
      </button>
    );
  }
  render(
    <ToastProvider>
      <Both />
    </ToastProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "raise" }));
  const message = screen.getByText("Categorised");
  const toast = toastOf("Categorised");
  const actions = ["Undo", "Create rule"].map((name) =>
    within(toast).getByRole("button", { name }),
  );
  for (const a of actions) {
    // Button's secondary look at its small size: a border, never bare primary text.
    expect(a).toHaveClass("border", "border-border-strong", "min-h-8");
    expect(a).not.toHaveClass("text-primary");
    expect(message).not.toContainElement(a);
  }
  // One row of their own, after the message and right-aligned.
  const row = actions[0]!.parentElement!;
  expect(row).toContainElement(actions[1]!);
  expect(row).toHaveClass("justify-end");
  expect(row).not.toContainElement(message);
  expect(
    message.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The close button stays on the message's line, outside the actions' row.
  expect(row).not.toContainElement(
    within(toast).getByRole("button", { name: "common.dismiss" }),
  );
  await user.click(actions[0]!);
  expect(undo).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Categorised")).not.toBeInTheDocument();
});
