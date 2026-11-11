import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Wallet } from "lucide-react";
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

test("a description is announced with the switch, which is still named by its label", () => {
  render(
    <Switch
      label="Show in Expenses"
      description="Its balance isn't affected."
      checked
      onChange={() => {}}
    />,
  );
  const control = screen.getByRole("switch", { name: "Show in Expenses" });
  expect(control).toHaveAccessibleDescription("Its balance isn't affected.");
  expect(screen.getByText("Its balance isn't affected.")).toBeVisible();
});

test("without a description the switch has none", () => {
  const { container } = render(
    <Switch label="Transfers" checked={false} onChange={() => {}} />,
  );
  expect(screen.getByRole("switch")).not.toHaveAttribute("aria-describedby");
  // The plain markup: the switch and its label text, nothing more.
  expect(container.querySelector("label")?.children).toHaveLength(2);
});

test("a held switch stays focusable but ignores presses, and says it is unavailable", async () => {
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(<Switch label="Transfers" checked held onChange={onChange} />);
  const control = screen.getByRole("switch", { name: "Transfers" });
  expect(control).toHaveAttribute("aria-disabled", "true");
  // Not `disabled`: a control that becomes disabled under the focus drops it.
  expect(control).toBeEnabled();
  await user.click(control);
  control.focus();
  await user.keyboard(" ");
  expect(control).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();
});

test("an icon sits between the control and the label, hidden from assistive tech", () => {
  const { container } = render(
    <Switch label="Expenses" icon={Wallet} checked onChange={() => {}} />,
  );
  const label = container.querySelector("label")!;
  const [control, icon, text] = Array.from(label.children);
  expect(control).toBe(screen.getByRole("switch", { name: "Expenses" }));
  expect(icon).toHaveClass("lucide-wallet", "h-4", "w-4", "text-text-muted");
  expect(icon).toHaveAttribute("aria-hidden", "true");
  expect(text).toHaveTextContent("Expenses");
});

test("with a description, the icon lines up with the label's first line", () => {
  const { container } = render(
    <Switch
      label="Dashboard"
      description="Always visible"
      icon={Wallet}
      checked
      onChange={() => {}}
    />,
  );
  const icon = container.querySelector("svg.lucide-wallet");
  expect(icon).toHaveClass("mt-0.5");
  expect(
    screen.getByRole("switch", { name: "Dashboard" }),
  ).toHaveAccessibleDescription("Always visible");
});
