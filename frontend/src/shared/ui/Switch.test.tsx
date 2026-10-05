import { render, screen } from "@testing-library/react";
import { Switch } from "./Switch";

test("renders the label as visible text and still names the control", () => {
  render(<Switch label="Transfers" checked={false} onChange={() => {}} />);
  // The label was aria-label only, which left the admin "Menu entries" card as an
  // unlabelled column of switches for sighted users.
  expect(screen.getByText("Transfers")).toBeVisible();
  expect(screen.getByRole("switch", { name: "Transfers" })).toBeInTheDocument();
});

test("hideLabel keeps the accessible name without visible text", () => {
  render(<Switch label="Utility" hideLabel checked onChange={() => {}} />);
  expect(screen.queryByText("Utility")).not.toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Utility" })).toBeInTheDocument();
});

test("the off track uses the 3:1 control outline colour, not a card colour", () => {
  render(<Switch label="Transfers" checked={false} onChange={() => {}} />);
  const track = screen.getByRole("switch");
  expect(track).not.toHaveClass("bg-surface", "bg-surface-subtle");
  expect(track).toHaveClass("bg-input");
});
