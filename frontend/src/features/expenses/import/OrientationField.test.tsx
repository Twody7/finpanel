import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { OrientationField } from "./GridStep";
import type { Sheet } from "./wizardState";

const SHEET = {
  name: "House",
  orientation: "columns",
  headers: [],
  lines: [],
  warnings: [],
} as unknown as Sheet;

test("two layout fields for one sheet are separate radio groups", () => {
  // Utilities' import shows a shared sheet's layout under each utility using it. Radios named
  // after the sheet would form one group across both, and only the last would stay checked.
  render(
    <TestProviders>
      <OrientationField sheet={SHEET} disabled={false} onChange={() => {}} />
      <OrientationField sheet={SHEET} disabled={false} onChange={() => {}} />
    </TestProviders>,
  );
  const across = screen.getAllByRole("radio", { name: /Months go across/ });
  expect(across).toHaveLength(2);
  for (const radio of across) expect(radio).toBeChecked();
  expect(across[0]).not.toHaveAttribute(
    "name",
    across[1]!.getAttribute("name"),
  );
});
