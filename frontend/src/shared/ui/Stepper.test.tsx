import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Stepper } from "./Stepper";
import { TestProviders } from "@/test/providers";

const steps = [
  { key: "account", label: "Account", state: "done" as const },
  { key: "household", label: "Household", state: "skipped" as const },
  { key: "integrations", label: "Integrations", state: "current" as const },
  { key: "categories", label: "Categories", state: "todo" as const },
];

test("renders a horizontal, numbered list with the current step marked", () => {
  render(
    <TestProviders>
      <Stepper steps={steps} />
    </TestProviders>,
  );
  const list = screen.getByRole("list");
  expect(list.className).toContain("flex-row");
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(4);
  // Done steps show a check instead of their number; the others show 1-based numbers.
  expect(items[0]).toHaveTextContent("✓");
  expect(items[0]).not.toHaveTextContent("1");
  // Skipped steps keep their number (no strike-through) and say so in words.
  expect(items[1]).toHaveTextContent("2");
  expect(items[1]).toHaveTextContent("Skipped");
  expect(items[1]!.innerHTML).not.toContain("line-through");
  expect(items[2]).toHaveTextContent("3");
  expect(items[3]).toHaveTextContent("4");
  expect(items[2]).toHaveAttribute("aria-current", "step");
  expect(items[0]).not.toHaveAttribute("aria-current");
  expect(screen.getByText("Integrations")).toBeInTheDocument();
});

test("the list takes an accessible name and collapses below sm", () => {
  render(
    <TestProviders>
      <Stepper steps={steps} label="Setup progress" />
    </TestProviders>,
  );
  const list = screen.getByRole("list", { name: "Setup progress" });
  // Six anonymous circles say nothing on a phone; the host's "Step 3 of 6" line does.
  expect(list.className).toContain("hidden");
  expect(list.className).toContain("sm:flex");
});

test("visited steps can be clicked to go back; the others cannot", async () => {
  const onSelect = vi.fn();
  render(
    <TestProviders>
      <Stepper
        steps={[
          { ...steps[0]!, selectable: false },
          { ...steps[1]!, selectable: true },
          steps[2]!,
          steps[3]!,
        ]}
        onSelect={onSelect}
      />
    </TestProviders>,
  );
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(1);
  await userEvent.setup().click(buttons[0]!);
  expect(onSelect).toHaveBeenCalledWith("household");
});
