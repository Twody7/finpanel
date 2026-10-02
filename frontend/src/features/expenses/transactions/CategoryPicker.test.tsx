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
