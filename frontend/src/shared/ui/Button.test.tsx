import { render, screen } from "@testing-library/react";
import { Button } from "./Button";

// Dark theme's --accent and --negative are 400-weight colours: white on them is ~2.2:1 and
// ~2.7:1. The filled variants must use the --on-* foreground token, never a literal white.
test("filled variants take their foreground from the on-* tokens", () => {
  render(
    <>
      <Button variant="primary">Save</Button>
      <Button variant="danger">Delete</Button>
    </>,
  );
  const primary = screen.getByRole("button", { name: "Save" });
  const danger = screen.getByRole("button", { name: "Delete" });
  expect(primary).toHaveClass("bg-accent", "text-on-accent");
  expect(primary).not.toHaveClass("text-white");
  expect(danger).toHaveClass("bg-negative", "text-on-negative");
  expect(danger).not.toHaveClass("text-white");
});

// A `loading` button used to be visually identical to a disabled one: `aria-busy` and
// `disabled:opacity-50` fired, but nothing on screen actually said "working". Every async
// action in the app (Save, Revoke, Reconnect, Continue, Run now, Sync now) depends on this.
test("a loading button renders a spinner ahead of its label and keeps aria-busy", () => {
  render(<Button loading>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).toHaveAttribute("aria-busy", "true");
  const spinner = button.querySelector("svg[aria-hidden='true']");
  expect(spinner).toBeInTheDocument();
  expect(spinner).toHaveClass("animate-spin");
  // The spinner must precede the label so it reads as "working" rather than trailing decoration.
  expect(spinner?.parentElement?.firstElementChild).toBe(spinner);
  expect(spinner?.parentElement?.textContent).toBe("Save");
});

test("a normal button renders no spinner and no aria-busy attribute", () => {
  render(<Button>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).not.toHaveAttribute("aria-busy");
  expect(button.querySelector("svg")).not.toBeInTheDocument();
});
