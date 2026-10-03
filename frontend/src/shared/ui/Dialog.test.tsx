import { createRef } from "react";
import { render, screen } from "@testing-library/react";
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
