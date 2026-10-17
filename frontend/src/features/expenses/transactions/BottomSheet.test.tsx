import { StrictMode } from "react";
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
