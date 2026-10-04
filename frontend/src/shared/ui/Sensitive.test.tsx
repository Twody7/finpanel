import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { Sensitive } from "./Sensitive";

afterEach(() => localStorage.removeItem("finpanel.hideAmounts"));

test("shows the figure while amounts are visible", () => {
  render(
    <TestProviders>
      <Sensitive>€1,234.00</Sensitive>
    </TestProviders>,
  );
  expect(screen.getByText("€1,234.00")).not.toHaveAttribute("aria-hidden");
});

test("with Hide amounts on, the figure is blurred and screen readers hear 'hidden'", () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  render(
    <TestProviders>
      <Sensitive>€1,234.00</Sensitive>
    </TestProviders>,
  );
  const figure = screen.getByText("€1,234.00");
  expect(figure).toHaveAttribute("aria-hidden", "true");
  expect(figure).toHaveClass("blur-[0.4em]");
  expect(screen.getByText("hidden")).toHaveClass("sr-only");
});
