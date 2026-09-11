import { render, screen } from "@testing-library/react";
import { HomePage } from "./HomePage";
import { TestProviders } from "@/test/providers";

test("has an h1 and no <main> of its own (Layout owns the landmark)", () => {
  const { container } = render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
  expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  expect(container.querySelector("main")).toBeNull();
});
