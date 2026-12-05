import { createRef, StrictMode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { BottomSheet } from "./BottomSheet";

// A modal sheet makes the rest of the page inert, like a Dialog: while it is open the toasts
// render inside it, where they can still be clicked and focused.
const sheet = (open: boolean) => (
  <StrictMode>
    <TestProviders>
      <BottomSheet open={open} onClose={() => {}} title="Corner Bakery">
        <p>Details</p>
      </BottomSheet>
    </TestProviders>
  </StrictMode>
);

const toasts = () => document.querySelector("[data-toasts]");

test("while the sheet is open the toasts sit inside it, and come back out when it closes", () => {
  const { rerender } = render(sheet(true));
  const dialog = screen.getByRole("dialog", { name: "Corner Bakery" });
  expect(dialog).toContainElement(toasts() as HTMLElement);

  rerender(sheet(false));
  expect(dialog).not.toContainElement(toasts() as HTMLElement);
  expect(document.body).toContainElement(toasts() as HTMLElement);
});

function openSheet() {
  const onClose = vi.fn();
  render(
    <TestProviders>
      <BottomSheet open onClose={onClose} title="Corner Bakery">
        <input aria-label="Note" defaultValue="Weekly bread" />
      </BottomSheet>
    </TestProviders>,
  );
  return {
    onClose,
    sheet: screen.getByRole("dialog", { name: "Corner Bakery" }),
  };
}

test("a tap or click on the backdrop closes the sheet", async () => {
  const { onClose, sheet } = openSheet();
  await userEvent.setup().click(sheet);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("selecting a field's text by dragging and releasing above the sheet keeps it open", () => {
  const { onClose, sheet } = openSheet();
  // The click of a drag that leaves the sheet goes to the <dialog>, as a backdrop click does.
  fireEvent.pointerDown(screen.getByRole("textbox", { name: "Note" }));
  fireEvent.pointerUp(sheet);
  fireEvent.click(sheet);
  expect(onClose).not.toHaveBeenCalled();
});

test("actions sit just before Close, which keeps the outer corner; a long title wraps", () => {
  render(
    <TestProviders>
      <BottomSheet
        open
        onClose={() => {}}
        title="Corner Bakery and Patisserie of the Old Town"
        actions={<button type="button">Edit</button>}
      >
        <p>Details</p>
      </BottomSheet>
    </TestProviders>,
  );
  const edit = screen.getByRole("button", { name: "Edit" });
  expect(edit.nextElementSibling).toBe(
    screen.getByRole("button", { name: "Close" }),
  );
  const title = screen.getByRole("heading");
  expect(title).not.toHaveClass("truncate");
  expect(title).toHaveClass("min-w-0", "break-words");
});

test("initialFocus is focused on opening instead of Close", () => {
  const ref = createRef<HTMLButtonElement>();
  render(
    <TestProviders>
      <BottomSheet
        open
        onClose={() => {}}
        title="Corner Bakery"
        initialFocus={ref}
        actions={
          <button ref={ref} type="button">
            Edit
          </button>
        }
      >
        <p>Details</p>
      </BottomSheet>
    </TestProviders>,
  );
  expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
});

test("closed by its caller (open turned false), it doesn't call onClose back", () => {
  const onClose = vi.fn();
  const el = (open: boolean) => (
    <TestProviders>
      <BottomSheet open={open} onClose={onClose} title="Corner Bakery">
        <p>Details</p>
      </BottomSheet>
    </TestProviders>
  );
  const { rerender } = render(el(true));
  rerender(el(false));
  expect(onClose).not.toHaveBeenCalled();
});
