import { render, screen } from "@testing-library/react";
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
