import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CategoryEditor } from "./CategoryEditor";
import { TestProviders } from "@/test/providers";

const cats = [
  {
    id: "1",
    name: "Rent",
    emoji: "🏠",
    kind: "expense",
    is_utility: false,
    unit: null,
    sort_order: 0,
    archived_at: null,
    tracker_id: null,
    in_use: false,
  },
  {
    id: "2",
    name: "Water",
    emoji: "💧",
    kind: "expense",
    is_utility: true,
    unit: null,
    sort_order: 1,
    archived_at: null,
    tracker_id: null,
    in_use: false,
  },
  {
    id: "3",
    name: "Pets",
    emoji: "🐶",
    kind: "expense",
    is_utility: false,
    unit: null,
    sort_order: 2,
    archived_at: "2026-09-10T00:00:00Z",
    tracker_id: null,
    in_use: false,
  },
];

// jsdom lays nothing out, so give each table row a real box: dnd-kit's keyboard sensor picks
// the drop target from these rectangles.
const ROW_HEIGHT = 40;
beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const row = this.closest("tr");
      const rows = row ? Array.from(row.parentElement?.children ?? []) : [];
      const top = row ? rows.indexOf(row) * ROW_HEIGHT : 0;
      const rect = {
        x: 0,
        y: top,
        top,
        left: 0,
        width: 600,
        height: ROW_HEIGHT,
        right: 600,
        bottom: top + ROW_HEIGHT,
      };
      return { ...rect, toJSON: () => rect } as DOMRect;
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
});

function setup(props: { framed?: boolean } = {}) {
  const handlers = {
    onUpdate: vi.fn(),
    onReorder: vi.fn(),
    onArchive: vi.fn(),
    onRestore: vi.fn(),
    onCreate: vi.fn(),
  };
  render(
    <TestProviders>
      <CategoryEditor categories={cats} {...handlers} {...props} />
    </TestProviders>,
  );
  return handlers;
}

test("renames inline, toggles utility, archives and adds", async () => {
  const { onUpdate, onArchive, onCreate } = setup();
  const user = userEvent.setup();
  const rows = screen.getAllByRole("row").slice(1);
  // Archived categories are not rows in the table.
  expect(rows).toHaveLength(2);
  const rent = within(rows[0]!);
  await user.clear(rent.getByLabelText(/^name/i));
  await user.type(rent.getByLabelText(/^name/i), "Housing{enter}");
  expect(onUpdate).toHaveBeenCalledWith("1", { name: "Housing" });
  await user.click(rent.getByRole("switch", { name: /utility/i }));
  expect(onUpdate).toHaveBeenCalledWith("1", { is_utility: true });
  await user.click(rent.getByRole("button", { name: "Archive Rent" }));
  expect(onArchive).toHaveBeenCalledWith("1");
  await user.click(screen.getByRole("button", { name: /add category/i }));
  await user.type(screen.getByLabelText(/new category name/i), "Pets{enter}");
  expect(onCreate).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Pets", kind: "expense" }),
  );
});

test("reorders by dragging the handle with the keyboard", async () => {
  const { onReorder } = setup();
  const user = userEvent.setup();
  const handle = screen.getByRole("button", { name: "Drag to reorder Rent" });
  handle.focus();
  // Space picks the row up, ArrowDown moves it past Water, Space drops it.
  await user.keyboard(" ");
  await user.keyboard("{ArrowDown}");
  await user.keyboard(" ");
  expect(onReorder).toHaveBeenCalledWith(["2", "1"]);
});

test("lists archived categories apart and restores them", async () => {
  const { onRestore } = setup();
  const user = userEvent.setup();
  const section = screen.getByText("1 archived category").closest("details")!;
  await user.click(screen.getByText("1 archived category"));
  expect(within(section).getByText("Pets")).toBeInTheDocument();
  await user.click(
    within(section).getByRole("button", { name: "Restore Pets" }),
  );
  expect(onRestore).toHaveBeenCalledWith("3");
});

// jsdom computes no geometry, so "the aside sits beside the list at 20rem" is not
// observable here. What the old layout did was `flex w-full max-w-3xl flex-col gap-3`,
// stacking the table, the add form and the archived disclosure one under another in a
// capped-width column: this asserts the structural replacement instead - a grid root
// (never `max-w-3xl`) with the list in its own card and Add/Archived pinned in a second,
// `20rem` sticky aside card.
test("framed, it is one card held to its content's width, with Add in its header and the archived list inside", () => {
  setup({ framed: true });
  const card = screen.getByRole("region", { name: "Category list" });
  expect(card).toContainElement(screen.getByRole("table"));
  expect(card).toHaveClass("rounded-lg", "border", "bg-surface", "max-w-4xl");
  // Everything lives in the one card: no aside beside it.
  expect(
    screen.queryByRole("region", { name: "Manage categories" }),
  ).toBeNull();
  expect(
    within(card).getByRole("button", { name: /add category/i }),
  ).toBeInTheDocument();
  expect(within(card).getByText("1 archived category")).toBeInTheDocument();
});

// The setup wizard already puts its step in a card: there the editor must not add one of
// its own.
test("unframed (the default), it draws no card chrome", () => {
  setup();
  const region = screen.getByRole("region", { name: "Category list" });
  expect(region).not.toHaveClass("rounded-lg");
  expect(region).not.toHaveClass("bg-surface");
});

test("a category nothing uses can be deleted, after a confirmation; one in use only archived", async () => {
  const onDelete = vi.fn();
  const used = cats.map((c, i) => (i === 0 ? { ...c, in_use: true } : c));
  render(
    <TestProviders>
      <CategoryEditor
        categories={used}
        onUpdate={vi.fn()}
        onReorder={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onCreate={vi.fn()}
        onDelete={onDelete}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const [first, second] = used;
  expect(
    screen.queryByRole("button", { name: `Delete ${first!.name}` }),
  ).toBeNull();
  await user.click(
    screen.getByRole("button", { name: `Delete ${second!.name}` }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("This can't be undone.");
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(onDelete).toHaveBeenCalledWith(second!.id);
});

test("an empty list says so and offers the caller's action, not a bare header row", () => {
  render(
    <TestProviders>
      <CategoryEditor
        categories={[]}
        onUpdate={vi.fn()}
        onReorder={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onCreate={vi.fn()}
        emptyAction={<button type="button">Add default categories</button>}
      />
    </TestProviders>,
  );
  expect(screen.queryByRole("table")).toBeNull();
  const list = screen.getByRole("region", { name: "Category list" });
  expect(within(list).getByText("No categories yet")).toBeInTheDocument();
  expect(
    within(list).getByRole("button", { name: "Add default categories" }),
  ).toBeInTheDocument();
});

// "New category name" gained a bare `w-full` when the aside was introduced: inside the
// 20rem aside at `2xl` that is fine, but below it the aside is a full-width grid row and an
// uncapped text input stretches to the page width. A human-typed single-line value needs
// `max-w-sm` regardless of which track it sits in.
test("the new-category name field is capped, not a bare w-full", async () => {
  setup();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /add category/i }));
  const nameField = screen.getByLabelText(/new category name/i);
  expect(nameField.className).toContain("max-w-sm");
});

// The drag hint used to live only in a `title=` tooltip a keyboard/touch user never sees.
test("the drag hint is visible text in the aside, not only a title tooltip", () => {
  setup();
  expect(
    screen.getByText(/drag to reorder, or focus and press space/i),
  ).toBeInTheDocument();
  // The title stays too, for a mouse user hovering the handle.
  expect(
    screen.getByRole("button", { name: "Drag to reorder Rent" }),
  ).toHaveAttribute(
    "title",
    "Drag to reorder, or focus and press Space, then the arrow keys",
  );
});

test("the kind says what money against it counts as, as visible text and on each select", () => {
  setup();
  const hint =
    "Expense: money in counts as a refund. Income: money out counts as a reversal.";
  expect(screen.getByText(hint)).toBeInTheDocument();
  // A utility's select adds why Income is off (tested below).
  for (const select of screen.getAllByRole("combobox", { name: "Kind" }))
    expect(select).toHaveAccessibleDescription(
      expect.stringMatching(new RegExp(`^${hint.replace(/\./g, "\\.")}`)),
    );
});

const withUnit = (unit: string | null) => [
  { ...cats[1]!, unit },
  {
    id: "4",
    name: "Salary",
    emoji: "💼",
    kind: "income",
    is_utility: false,
    unit: null,
    sort_order: 3,
    archived_at: null,
    tracker_id: null,
    in_use: false,
  },
];

function setupUnit(unit: string | null) {
  const handlers = {
    onUpdate: vi.fn(),
    onReorder: vi.fn(),
    onArchive: vi.fn(),
    onRestore: vi.fn(),
    onCreate: vi.fn(),
  };
  const ui = (list: typeof cats) => (
    <TestProviders>
      <CategoryEditor categories={list} {...handlers} />
    </TestProviders>
  );
  const view = render(ui(withUnit(unit) as unknown as typeof cats));
  return { ...handlers, view, ui };
}

test("shows the unit input only while Utility is on", () => {
  setup();
  expect(screen.getByLabelText("Unit for Water")).toBeInTheDocument();
  expect(screen.queryByLabelText("Unit for Rent")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Unit for Water")).toHaveAttribute(
    "maxlength",
    "16",
  );
});

test("saves a trimmed unit on blur and on Enter, only when changed", async () => {
  const { onUpdate } = setupUnit(null);
  const user = userEvent.setup();
  const input = screen.getByLabelText("Unit for Water");
  await user.click(input);
  await user.tab();
  expect(onUpdate).not.toHaveBeenCalled();
  await user.type(input, " kWh {enter}");
  expect(onUpdate).toHaveBeenCalledWith("2", { unit: "kWh" });
  onUpdate.mockClear();
  await user.type(input, "x");
  await user.tab();
  expect(onUpdate).toHaveBeenCalledWith("2", { unit: "kWhx" });
});

test("clearing the unit sends an empty string", async () => {
  const { onUpdate } = setupUnit("m3");
  const user = userEvent.setup();
  const input = screen.getByLabelText("Unit for Water");
  expect(input).toHaveValue("m3");
  await user.clear(input);
  await user.tab();
  expect(onUpdate).toHaveBeenCalledWith("2", { unit: "" });
});

test("turning Utility on focuses an empty unit input, not a kept one", () => {
  const { view, ui } = setupUnit(null);
  const off = (unit: string | null) =>
    [{ ...withUnit(unit)[0]!, is_utility: false }] as unknown as typeof cats;
  const on = (unit: string | null) =>
    [{ ...withUnit(unit)[0]!, is_utility: true }] as unknown as typeof cats;
  view.rerender(ui(off(null)));
  expect(screen.queryByLabelText("Unit for Water")).not.toBeInTheDocument();
  view.rerender(ui(on(null)));
  expect(screen.getByLabelText("Unit for Water")).toHaveFocus();
  (document.activeElement as HTMLElement).blur();
  view.rerender(ui(off("kWh")));
  view.rerender(ui(on("kWh")));
  expect(screen.getByLabelText("Unit for Water")).not.toHaveFocus();
});

test("an income row has no Utility switch", () => {
  setupUnit(null);
  const row = screen.getByDisplayValue("Salary").closest("tr")!;
  expect(within(row).queryByRole("switch")).not.toBeInTheDocument();
  expect(within(row).queryByLabelText(/^Unit for/)).not.toBeInTheDocument();
});

test("Income is disabled in Kind while Utility is on", () => {
  setup();
  const opt = (name: string) =>
    within(
      within(screen.getByDisplayValue(name).closest("tr")!).getByLabelText(
        "Kind",
      ),
    ).getByRole("option", { name: /^Income/ });
  const locked =
    "A utility is always an expense: switch Utility off to make it income.";
  // The label stays "Income", so the Kind column keeps its width when Utility flips.
  expect(opt("Water")).toBeDisabled();
  expect(opt("Water")).toHaveTextContent(/^Income$/);
  expect(opt("Water")).toHaveAttribute("title", locked);
  expect(opt("Rent")).toBeEnabled();
  expect(opt("Rent")).toHaveTextContent(/^Income$/);
  expect(opt("Rent")).not.toHaveAttribute("title");
  // Why, under the list, and in the locked select's description only.
  expect(screen.getByText(locked)).toBeInTheDocument();
  const kind = (name: string) =>
    within(screen.getByDisplayValue(name).closest("tr")!).getByLabelText(
      "Kind",
    );
  expect(kind("Water")).toHaveAccessibleDescription(
    `Expense: money in counts as a refund. Income: money out counts as a reversal. ${locked}`,
  );
  expect(kind("Rent")).toHaveAccessibleDescription(
    "Expense: money in counts as a refund. Income: money out counts as a reversal.",
  );
});

test("no utility row, no line about utilities under the list", () => {
  render(
    <TestProviders>
      <CategoryEditor
        categories={cats.filter((c) => !c.is_utility)}
        onUpdate={vi.fn()}
        onReorder={vi.fn()}
        onArchive={vi.fn()}
        onRestore={vi.fn()}
        onCreate={vi.fn()}
      />
    </TestProviders>,
  );
  expect(
    screen.getAllByRole("combobox", { name: "Kind" }).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByText(/A utility is always an expense/)).toBeNull();
});

test("the unit input keeps focus and its value after Enter saves it", async () => {
  const { view, ui } = setupUnit(null);
  const user = userEvent.setup();
  const input = screen.getByLabelText("Unit for Water");
  await user.type(input, "kWh{enter}");
  // The server's answer comes back with the saved unit.
  view.rerender(ui(withUnit("kWh") as unknown as typeof cats));
  const after = screen.getByLabelText("Unit for Water");
  expect(after).toBe(input);
  expect(after).toHaveFocus();
  expect(after).toHaveValue("kWh");
});

test("a unit changed elsewhere shows in the input while it is not focused", () => {
  const { view, ui } = setupUnit("m3");
  view.rerender(ui(withUnit("L") as unknown as typeof cats));
  expect(screen.getByLabelText("Unit for Water")).toHaveValue("L");
});

test("the table scrolls inside its own box, which holds its sr-only headers too", () => {
  setup();
  const table = screen.getByRole("table");
  const scroller = table.parentElement!;
  expect(scroller).toHaveClass("overflow-x-auto");
  // An sr-only header is absolutely positioned: without a positioned scroller it escapes
  // the scroll box and widens the page itself on a phone.
  expect(scroller).toHaveClass("relative");
  expect(within(table).getByText("Actions")).toHaveClass("sr-only");
});

test("in a narrow box the table tightens its cells and the name's floor, wide it keeps them", () => {
  setup();
  const table = screen.getByRole("table");
  // The scroller is the container its cells measure, so the same editor fits a phone
  // and keeps its wide layout beside a list or on a laptop.
  expect(table.parentElement!.className).toContain(
    "[container-type:inline-size]",
  );
  const wide = "[@container(min-width:30rem)]:px-3";
  const cells = [
    ...within(table).getAllByRole("columnheader"),
    ...within(table).getAllByRole("cell"),
  ];
  for (const cell of cells) {
    const classes = cell.className.split(/\s+/);
    expect(classes).toContain("px-1");
    expect(classes).toContain(wide);
    // Only one base padding, so the stylesheet's order can't pick the wrong one.
    expect(classes).not.toContain("px-3");
  }
  const name = within(table).getByRole("columnheader", { name: "Name" });
  expect(name).toHaveClass(
    "min-w-[4.5rem]",
    "[@container(min-width:30rem)]:min-w-[10rem]",
  );
});
