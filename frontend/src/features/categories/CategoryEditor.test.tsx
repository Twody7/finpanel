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
    sort_order: 0,
    archived_at: null,
  },
  {
    id: "2",
    name: "Water",
    emoji: "💧",
    kind: "expense",
    is_utility: true,
    sort_order: 1,
    archived_at: null,
  },
  {
    id: "3",
    name: "Pets",
    emoji: "🐶",
    kind: "expense",
    is_utility: false,
    sort_order: 2,
    archived_at: "2026-09-10T00:00:00Z",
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

function setup() {
  const handlers = {
    onUpdate: vi.fn(),
    onReorder: vi.fn(),
    onArchive: vi.fn(),
    onRestore: vi.fn(),
    onCreate: vi.fn(),
  };
  render(
    <TestProviders>
      <CategoryEditor categories={cats} {...handlers} />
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
test("root is a grid with a 20rem sticky aside, not a max-w-3xl flex-col stack", () => {
  setup();

  // The table sits in its own card, the first grid child.
  const table = screen.getByRole("table");
  const listCard = table.closest(".rounded-lg.bg-surface-muted") as HTMLElement;
  const root = listCard.parentElement as HTMLElement;
  expect(root.className).toContain("grid");
  expect(root.className).toContain("xl:grid-cols-[minmax(0,1fr)_20rem]");
  expect(root.className).not.toContain("max-w-3xl");
  expect(root.className).not.toContain("flex-col");
  expect(listCard.parentElement).toBe(root);

  // Add category and the archived disclosure share a second card, the other grid child,
  // sticky at `xl`.
  const addButton = screen.getByRole("button", { name: /add category/i });
  const asideCard = addButton.closest(
    ".rounded-lg.bg-surface-muted",
  ) as HTMLElement;
  expect(asideCard).not.toBe(listCard);
  expect(asideCard.parentElement).toBe(root);
  expect(asideCard.className).toContain("xl:sticky");
  const archivedSummary = screen.getByText("1 archived category");
  expect(within(asideCard).getByText(archivedSummary.textContent!)).toBe(
    archivedSummary,
  );
});

// "New category name" gained a bare `w-full` when the aside was introduced: inside the
// 20rem aside at `xl` that is fine, but below `xl` the aside is a full-width grid row and an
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
