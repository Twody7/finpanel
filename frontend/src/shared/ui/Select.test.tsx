import { render, screen } from "@testing-library/react";
import { Select } from "./Select";

test("draws its own chevron inset from the edge with matching right padding", () => {
  render(
    <Select
      label="Currency"
      options={[{ value: "EUR", label: "EUR" }]}
      defaultValue="EUR"
    />,
  );
  const select = screen.getByLabelText("Currency");
  expect(select.className).toContain("appearance-none");
  expect(select.className).toContain("pr-9");
  expect(select.className).toContain("bg-[right_0.75rem_center]");
});
