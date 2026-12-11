import { render, screen } from "@testing-library/react";
import { PageHeader } from "./PageHeader";

function Nothing() {
  return null;
}

test("an actions slot that renders nothing leaves no row behind", () => {
  render(<PageHeader title="Budget" actions={<Nothing />} />);
  const header = screen.getByRole("banner");
  const actions = header.lastElementChild as HTMLElement;
  expect(actions).toBeEmptyDOMElement();
  // `empty:hidden`: an empty wrapper takes no space, so a wrapped header gains no gap row.
  expect(actions).toHaveClass("empty:hidden");
});

test("actions that render show beside the title", () => {
  render(
    <PageHeader title="Budget" actions={<button type="button">Add</button>} />,
  );
  expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
});
