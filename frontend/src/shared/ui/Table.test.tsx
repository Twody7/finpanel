import { fireEvent, render, screen } from "@testing-library/react";
import { Table } from "./Table";

const columns = [
  { key: "name", header: "Name", render: (r: { name: string }) => r.name },
];

test("a pending fetch shows placeholder rows, not an empty table", () => {
  const { container } = render(
    <Table columns={columns} rows={[]} loading empty="Nothing here" />,
  );
  // "Still fetching" and "genuinely empty" used to be pixel-identical.
  expect(container.querySelectorAll("tbody tr").length).toBeGreaterThan(0);
  expect(container.querySelector("tbody")).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByText("Nothing here")).not.toBeInTheDocument();
});

test("a finished fetch with no rows shows the empty node", () => {
  render(<Table columns={columns} rows={[]} empty="Nothing here" />);
  expect(screen.getByText("Nothing here")).toBeInTheDocument();
});

test("rows win over both", () => {
  render(
    <Table columns={columns} rows={[{ name: "Rent" }]} empty="Nothing here" />,
  );
  expect(screen.getByText("Rent")).toBeInTheDocument();
  expect(screen.queryByText("Nothing here")).not.toBeInTheDocument();
});

test("keeps a row's DOM identity when the list is reordered", async () => {
  const columns = [
    {
      key: "name",
      header: "Name",
      render: (r: { id: string; name: string }) => (
        <input aria-label={r.name} defaultValue={r.name} />
      ),
    },
  ];
  const a = { id: "a", name: "Alpha" };
  const b = { id: "b", name: "Beta" };
  const { rerender } = render(
    <Table columns={columns} rows={[a, b]} rowKey={(r) => r.id} />,
  );
  // Type into Alpha, then let a refetch return the rows the other way round.
  const alpha = screen.getByLabelText("Alpha") as HTMLInputElement;
  alpha.value = "Alpha edited";
  rerender(<Table columns={columns} rows={[b, a]} rowKey={(r) => r.id} />);
  // Keyed by id, the edit travels with Alpha. Keyed by index it would land on Beta.
  expect((screen.getByLabelText("Alpha") as HTMLInputElement).value).toBe(
    "Alpha edited",
  );
});

test("onOpenRow opens a row from a cell click, but not from a control column's cell", () => {
  const onOpenRow = vi.fn();
  const rows = [{ id: "a", name: "Groceries" }];
  render(
    <Table
      columns={[
        {
          key: "name",
          header: "Name",
          render: (r: { id: string; name: string }) => r.name,
        },
        {
          key: "actions",
          header: "Actions",
          render: () => <button type="button">Delete</button>,
        },
      ]}
      rows={rows}
      rowKey={(r) => r.id}
      onOpenRow={onOpenRow}
      controlColumns={["actions"]}
    />,
  );
  const click = (el: Element) => {
    fireEvent.mouseDown(el, { button: 0 });
    fireEvent.click(el, { button: 0 });
  };
  const cell = screen.getByText("Groceries");
  expect(cell.closest("tr")).toHaveClass("cursor-pointer");
  click(cell);
  expect(onOpenRow).toHaveBeenCalledWith(rows[0]);
  const button = screen.getByRole("button", { name: "Delete" });
  const controlCell = button.closest("td")!;
  expect(controlCell).toHaveAttribute("data-row-control");
  // A near miss beside the control does nothing, and so does the control itself.
  click(controlCell);
  click(button);
  expect(onOpenRow).toHaveBeenCalledTimes(1);
});

test("without onOpenRow rows are not pointer targets", () => {
  render(<Table columns={columns} rows={[{ name: "Rent" }]} />);
  expect(screen.getByText("Rent").closest("tr")).not.toHaveClass(
    "cursor-pointer",
  );
});
