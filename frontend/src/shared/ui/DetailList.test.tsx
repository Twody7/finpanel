import { render, screen } from "@testing-library/react";
import { DetailList } from "./DetailList";

test("renders each fact as a term and its definition, leaving out absent values", () => {
  const { container } = render(
    <DetailList
      items={[
        { label: "Date", value: "12 Nov 2026" },
        { label: "Category", value: <span>Groceries</span> },
        { label: "Counts in", value: null },
        { label: "Note", value: undefined },
      ]}
    />,
  );
  const terms = screen.getAllByRole("term").map((n) => n.textContent);
  const values = screen.getAllByRole("definition").map((n) => n.textContent);
  expect(terms).toEqual(["Date", "Category"]);
  expect(values).toEqual(["12 Nov 2026", "Groceries"]);
  expect(container.querySelector("dl")).toBeInTheDocument();
});

test("stacks by its own width: two columns only from 30rem of its container", () => {
  const { container } = render(
    <DetailList items={[{ label: "Date", value: "12 Nov 2026" }]} />,
  );
  expect(container.firstElementChild).toHaveClass(
    "[container-type:inline-size]",
  );
  expect(screen.getByRole("term").parentElement).toHaveClass(
    "[@container(min-width:30rem)]:grid-cols-[9rem_1fr]",
  );
  expect(screen.getByRole("definition")).toHaveClass("break-words");
});
