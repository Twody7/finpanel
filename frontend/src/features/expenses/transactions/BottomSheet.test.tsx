import { StrictMode } from "react";
import { render, screen } from "@testing-library/react";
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
