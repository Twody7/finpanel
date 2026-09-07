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
];

test("renames inline, toggles utility, reorders and archives", async () => {
  const onUpdate = vi.fn(),
    onReorder = vi.fn(),
    onArchive = vi.fn(),
    onCreate = vi.fn();
  render(
    <TestProviders>
      <CategoryEditor
        categories={cats}
        onCreate={onCreate}
        onUpdate={onUpdate}
        onArchive={onArchive}
        onReorder={onReorder}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const rows = screen.getAllByRole("row").slice(1);
  const rent = within(rows[0]!);
  await user.clear(rent.getByLabelText(/name/i));
  await user.type(rent.getByLabelText(/name/i), "Housing{enter}");
  expect(onUpdate).toHaveBeenCalledWith("1", { name: "Housing" });
  await user.click(rent.getByRole("switch", { name: /utility/i }));
  expect(onUpdate).toHaveBeenCalledWith("1", { is_utility: true });
  await user.click(within(rows[1]!).getByRole("button", { name: /move up/i }));
  expect(onReorder).toHaveBeenCalledWith(["2", "1"]);
  await user.click(rent.getByRole("button", { name: /archive/i }));
  expect(onArchive).toHaveBeenCalledWith("1");
  await user.click(screen.getByRole("button", { name: /add category/i }));
  await user.type(screen.getByLabelText(/new category name/i), "Pets{enter}");
  expect(onCreate).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Pets", kind: "expense" }),
  );
});
