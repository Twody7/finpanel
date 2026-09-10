import { render, screen } from "@testing-library/react";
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
