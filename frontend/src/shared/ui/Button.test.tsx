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
