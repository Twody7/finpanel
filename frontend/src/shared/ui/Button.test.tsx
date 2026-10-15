import { render, screen } from "@testing-library/react";
import { Button } from "./Button";

// Dark theme's --primary and --danger are light colours: white on them is 3.3:1 and 2.8:1.
// The filled variants must use the --on-* foreground token, never a literal white.
test("filled variants take their foreground from the on-* tokens", () => {
  render(
    <>
      <Button variant="primary">Save</Button>
      <Button variant="danger">Delete</Button>
    </>,
  );
  const primary = screen.getByRole("button", { name: "Save" });
  const danger = screen.getByRole("button", { name: "Delete" });
  expect(primary).toHaveClass("bg-primary", "text-on-primary");
  expect(primary).not.toHaveClass("text-white");
  expect(danger).toHaveClass("bg-danger", "text-on-danger");
  expect(danger).not.toHaveClass("text-white");
});

// A `loading` button used to be visually identical to a disabled one: `aria-busy` and
// `disabled:opacity-50` fired, but nothing on screen actually said "working". Every async
// action in the app (Save, Revoke, Reconnect, Continue, Run now, Sync all) depends on this.
test("a loading button renders a spinner ahead of its label and keeps aria-busy", () => {
  render(<Button loading>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).toHaveAttribute("aria-busy", "true");
  const spinner = button.querySelector("svg[aria-hidden='true']");
  expect(spinner).toBeInTheDocument();
  expect(spinner).toHaveClass("animate-spin");
  // The spinner must precede the label so it reads as "working" rather than trailing decoration.
  expect(button.firstElementChild).toBe(spinner);
  expect(button.textContent).toBe("Save");
});

test("a normal button renders no spinner and no aria-busy attribute", () => {
  render(<Button>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).not.toHaveAttribute("aria-busy");
  expect(button.querySelector("svg")).not.toBeInTheDocument();
});

// Secondary once shared the card colour exactly - no border, no shadow - and vanished on a
// card. Cards are bg-surface now, which secondary shares, so its strong border is what makes
// it a button; it must never lose it.
test("the secondary variant carries a strong border on its surface ground", () => {
  render(<Button variant="secondary">Test connection</Button>);
  const button = screen.getByRole("button", { name: "Test connection" });
  expect(button).toHaveClass("border", "border-border-strong", "bg-surface");
});

test("the danger-outline variant is an outlined button with danger text and no fill", () => {
  render(<Button variant="danger-outline">Regenerate</Button>);
  const button = screen.getByRole("button", { name: "Regenerate" });
  expect(button).toHaveClass("border", "bg-surface", "text-danger");
  expect(button).not.toHaveClass("bg-danger");
  expect(button).not.toHaveClass("text-text");
});
