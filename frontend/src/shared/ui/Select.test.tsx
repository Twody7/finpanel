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
  // The chevron is an icon positioned over the control, not a background image, so it can
  // take the theme's muted colour.
  expect(select.parentElement?.querySelector("svg")).toHaveClass(
    "pointer-events-none",
    "absolute",
  );
});

test("a width passed in sizes the wrapper the chevron sits in", () => {
  render(
    <Select
      label="Currency"
      className="w-48"
      options={[{ value: "EUR", label: "EUR" }]}
    />,
  );
  const select = screen.getByLabelText("Currency");
  expect(select).toHaveClass("w-full");
  expect(select.parentElement).toHaveClass("relative", "w-48");
});

test("further options sit under their own headings, after the plain ones", () => {
  render(
    <Select
      label="Account"
      options={[{ value: "a", label: "Wallet" }]}
      groups={[
        { label: "Other accounts", options: [{ value: "b", label: "Broker" }] },
      ]}
    />,
  );
  const select = screen.getByLabelText("Account");
  expect(
    Array.from(select.querySelectorAll("option")).map((o) => o.textContent),
  ).toEqual(["Wallet", "Broker"]);
  expect(
    screen.getByRole("group", { name: "Other accounts" }),
  ).toContainElement(screen.getByRole("option", { name: "Broker" }));
});
