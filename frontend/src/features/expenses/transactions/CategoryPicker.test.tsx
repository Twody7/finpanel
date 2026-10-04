import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { CATEGORIES } from "../fixtures";
import { CategoryPicker } from "./CategoryPicker";
import { buildOptions } from "./pickerOptions";

const options = buildOptions({
  categories: CATEGORIES,
  amount: "-1",
  shortlist: ["c-health"],
  possibleTransfer: null,
  labels: { transfer: "Internal transfer", exclude: "Exclude" },
});

test("is an ARIA 1.2 combobox whose active option is announced", () => {
  render(
    <TestProviders>
      <CategoryPicker
        id="p"
        label="Category for Corner Grocer"
        display="Choose…"
        options={options}
        open
        query=""
        activeOption={1}
        tabIndex={0}
        onToggle={() => {}}
        onPick={() => {}}
      />
    </TestProviders>,
  );
  const box = screen.getByRole("combobox", { name: "Category for Corner Grocer" });
  expect(box).toHaveAttribute("aria-expanded", "true");
  const active = screen.getAllByRole("option")[1]!;
  expect(box).toHaveAttribute("aria-activedescendant", active.id);
  expect(active).toHaveAttribute("aria-selected", "true");
  expect(screen.getAllByRole("option")[0]).toHaveTextContent("1");
});

test("picking with the mouse reports the option", async () => {
  const onPick = vi.fn();
  render(
    <TestProviders>
      <CategoryPicker
        id="p"
        label="x"
        display="Choose…"
        options={options}
        open
        query=""
        activeOption={0}
        tabIndex={0}
        onToggle={() => {}}
        onPick={onPick}
      />
    </TestProviders>,
  );
  await userEvent.click(screen.getByRole("option", { name: /Food/ }));
  expect(onPick).toHaveBeenCalledWith(
    expect.objectContaining({ categoryId: "c-food" }),
  );
});

const renderOpen = () =>
  render(
    <TestProviders>
      <CategoryPicker
        id="p"
        label="x"
        display="Choose…"
        options={options}
        open
        query=""
        activeOption={0}
        tabIndex={0}
        onToggle={() => {}}
        onPick={() => {}}
      />
    </TestProviders>,
  );

test("the popover hangs under the trigger at its width, so the Amount column stays visible", () => {
  renderOpen();
  const popover = screen.getByRole("listbox").parentElement!;
  expect(popover).toHaveClass("left-0", "w-full", "top-full");
  expect(popover).not.toHaveClass("right-0");
  expect(popover).not.toHaveClass("w-72");
  // Long names truncate; the full name stays reachable.
  expect(screen.getByRole("option", { name: /Child health/ })).toHaveAttribute(
    "title",
    "Child health",
  );
});

test("near the bottom of the viewport the popover opens upwards", () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue({
      top: window.innerHeight - 40,
      bottom: window.innerHeight - 10,
      left: 0,
      right: 240,
      width: 240,
      height: 30,
      x: 0,
      y: window.innerHeight - 40,
      toJSON: () => ({}),
    });
  renderOpen();
  const popover = screen.getByRole("listbox").parentElement!;
  expect(popover).toHaveClass("bottom-full");
  expect(popover).not.toHaveClass("top-full");
  rect.mockRestore();
});

test("the trigger draws the shared select chevron, not a text glyph", () => {
  renderOpen();
  const box = screen.getByRole("combobox");
  expect(box).not.toHaveTextContent("▾");
  expect(box.querySelector("svg.lucide-chevron-down")).toBeInTheDocument();
});

test("the trigger can point at a description, such as the rule that sorted the row", () => {
  render(
    <TestProviders>
      <span id="why">Sorted by rule: edp</span>
      <CategoryPicker
        id="p"
        label="Category for EDP"
        display="Food"
        mark="🍽️"
        quiet
        describedBy="why"
        options={options}
        open={false}
        query=""
        activeOption={0}
        tabIndex={0}
        onToggle={() => {}}
        onPick={() => {}}
      />
    </TestProviders>,
  );
  const box = screen.getByRole("combobox", { name: "Category for EDP" });
  expect(box).toHaveAccessibleDescription("Sorted by rule: edp");
  // A sorted trigger is a content-sized chip: mark, name, then its chevron.
  expect(box).toHaveClass("inline-flex", "h-8", "max-w-full");
  expect(box).toHaveTextContent("🍽️Food");
  expect(box.querySelector("svg.lucide-chevron-down")).toBeInTheDocument();
});
