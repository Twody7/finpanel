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

test("the off state does not use the card colour it sits on", () => {
  render(<Switch label="Transfers" checked={false} onChange={() => {}} />);
  const track = screen.getByRole("switch");
  expect(track).not.toHaveClass("bg-surface-muted");
  expect(track).toHaveClass("bg-text-muted/30", "ring-1");
});
