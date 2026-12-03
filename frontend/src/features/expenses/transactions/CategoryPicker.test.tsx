import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { TestProviders } from "@/test/providers";
import type { Txn } from "../api";
import { CATEGORIES, txn } from "../fixtures";
import { CategoryPicker } from "./CategoryPicker";
import {
  buildOptions,
  optionsForRow,
  type PickerOption,
} from "./pickerOptions";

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
  const box = screen.getByRole("combobox", {
    name: "Category for Corner Grocer",
  });
  expect(box).toHaveAttribute("aria-expanded", "true");
  const active = screen.getAllByRole("option")[1]!;
  expect(box).toHaveAttribute("aria-activedescendant", active.id);
  expect(active).toHaveAttribute("aria-selected", "true");
  // Suggestions carry no number keys any more.
  expect(screen.getAllByRole("option")[0]?.querySelector(".kbd")).toBeNull();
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

const renderOpen = (note?: string) =>
  render(
    <TestProviders>
      <CategoryPicker
        id="p"
        label="x"
        display="Choose…"
        note={note}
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

test("a footnote counts in the room it needs: with one it opens upwards sooner", () => {
  const height = window.innerHeight;
  window.innerHeight = 1000;
  // 400px below the trigger and 570 above: room under it for the list alone, not for the
  // list and a footnote.
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue({
      top: 570,
      bottom: 600,
      left: 0,
      right: 240,
      width: 240,
      height: 30,
      x: 0,
      y: 570,
      toJSON: () => ({}),
    });
  try {
    renderOpen();
    expect(screen.getByRole("listbox").parentElement!).toHaveClass("top-full");
    cleanup();
    renderOpen(
      "It has no date, so it stays in one of its tracker's categories.",
    );
    expect(screen.getByRole("listbox").parentElement!).toHaveClass(
      "bottom-full",
    );
  } finally {
    rect.mockRestore();
    window.innerHeight = height;
  }
});

test("the trigger draws the shared select chevron, not a text glyph", () => {
  renderOpen();
  const box = screen.getByRole("combobox");
  expect(box).not.toHaveTextContent("▾");
  expect(box.querySelector("svg.lucide-chevron-down")).toBeInTheDocument();
});

test("a rule-set chip says why through its description; the lightning lives in its own column", () => {
  render(
    <TestProviders>
      <CategoryPicker
        id="p"
        label="Category for EDP"
        display="Food"
        mark="🍽️"
        quiet
        description="Set by rule “edp”"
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
  expect(box).toHaveAccessibleDescription("Set by rule “edp”");
  // A sorted trigger is a content-sized chip: mark, name, then its chevron.
  expect(box).toHaveClass("inline-flex", "h-8", "max-w-full");
  expect(box).toHaveTextContent(/^🍽️Food$/);
  expect(screen.getByText("Food")).toHaveClass("min-w-0", "truncate");
  expect(screen.getByText("Food").nextElementSibling).toHaveClass(
    "lucide-chevron-down",
  );
});

test("a trigger with nothing to explain is undescribed", () => {
  renderOpen();
  expect(screen.getByRole("combobox")).not.toHaveAttribute("aria-describedby");
});

const rowOptions = (o: Partial<Txn>) =>
  optionsForRow({
    row: txn(o),
    categories: CATEGORIES,
    locale: "pt-PT",
    t: ((key: string) =>
      ({
        "expenses.picker.transfer": "Internal transfer",
        "expenses.picker.exclude": "Exclude",
      })[key] ?? key) as unknown as TFunction,
  });

const renderWith = (opts: PickerOption[], keysHint?: string) =>
  render(
    <TestProviders>
      <CategoryPicker
        id="p"
        label="x"
        display="Food"
        options={opts}
        open
        query=""
        activeOption={1}
        tabIndex={0}
        keysHint={keysHint}
        onToggle={() => {}}
        onPick={() => {}}
      />
    </TestProviders>,
  );

test("the row's current outcome stays in the list, marked current", () => {
  renderWith(
    rowOptions({ classification: "categorised", category_id: "c-food" }),
  );
  const current = screen.getByRole("option", { name: "Food, current" });
  // A check, no word: the name says "current" to assistive tech.
  expect(current).not.toHaveTextContent("Current");
  expect(current.querySelector("svg.lucide-check")).toBeInTheDocument();
  // Only the one it has.
  expect(screen.getAllByRole("option", { name: /current/ })).toHaveLength(1);
  expect(
    screen
      .getByRole("option", { name: /^Exclude$/ })
      .querySelector("svg.lucide-check"),
  ).toBeNull();
});

test("an Excluded row's Exclude option is marked current too", () => {
  renderWith(rowOptions({ classification: "excluded" }));
  expect(
    screen.getByRole("option", { name: "Exclude, current" }),
  ).toBeInTheDocument();
});

test("a category against the money's direction says what it will count as", () => {
  renderWith(rowOptions({ amount: "30.0000" }));
  expect(
    screen.getByRole("option", { name: /^Food as refund$/ }),
  ).toBeInTheDocument();
  expect(screen.getByRole("option", { name: /^Salary$/ })).toBeInTheDocument();
  cleanup();
  renderWith(rowOptions({ amount: "-30.0000" }));
  expect(
    screen.getByRole("option", { name: /^Salary reduces income$/ }),
  ).toBeInTheDocument();
});

test("the open popover ends on a key strip, for sighted users only", () => {
  renderWith(options, "↑↓ choose · ↵ assign · Esc close");
  const strip = screen.getByText("↑↓ choose · ↵ assign · Esc close");
  expect(strip).toHaveAttribute("aria-hidden", "true");
  expect(strip).toHaveClass("border-t", "text-xs");
  expect(screen.getByRole("listbox").parentElement).toContainElement(strip);
});

test("without a key strip the popover has none", () => {
  renderWith(options);
  expect(screen.queryByText(/Esc close/)).not.toBeInTheDocument();
});

test("suggested options wear the rule's lightning and say so", () => {
  renderWith(
    rowOptions({
      classification: null,
      category_id: null,
      shortlist: ["c-health"],
    }),
  );
  const suggested = screen.getByRole("option", {
    name: "Health, suggested by a rule",
  });
  expect(suggested.querySelector("svg.lucide-zap")).toBeInTheDocument();
  // The rest of the list has none.
  expect(
    screen
      .getByRole("option", { name: "Food" })
      .querySelector("svg.lucide-zap"),
  ).toBeNull();
});
