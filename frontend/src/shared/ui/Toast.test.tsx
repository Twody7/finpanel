import { render, screen, within } from "@testing-library/react";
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
