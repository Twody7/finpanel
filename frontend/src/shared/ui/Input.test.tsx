import { render, screen } from "@testing-library/react";
import { Input } from "./Input";

test("a hint is announced with the input", () => {
  render(<Input label="Sync interval" hint="Between 1 and 168 hours" />);
  expect(screen.getByLabelText("Sync interval")).toHaveAccessibleDescription(
    "Between 1 and 168 hours",
  );
});

test("an error replaces the hint as the description", () => {
  render(<Input label="Amount" hint="In euros" error="Enter a number" />);
  expect(screen.getByLabelText("Amount")).toHaveAccessibleDescription(
    "Enter a number",
  );
});

test("hideLabel keeps the accessible name without rendering a visible label", () => {
  render(<Input label="Display name" hideLabel />);
  expect(screen.getByLabelText("Display name")).toBeInTheDocument();
  expect(screen.queryByText("Display name")).not.toBeInTheDocument();
});
