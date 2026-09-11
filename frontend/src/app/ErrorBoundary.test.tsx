import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "./ErrorBoundary";
import { AppCrashPage } from "./ErrorPages";
import { TestProviders } from "@/test/providers";

function Boom(): JSX.Element {
  throw new Error("kaboom");
}

test("a render throw shows the fallback instead of a blank page", () => {
  // React logs the caught error; silence it so the suite output stays readable.
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  render(
    <TestProviders>
      <ErrorBoundary fallback={<AppCrashPage />}>
        <Boom />
      </ErrorBoundary>
    </TestProviders>,
  );
  expect(
    screen.getByRole("heading", { name: /something went wrong/i }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /back to home/i }),
  ).toBeInTheDocument();
  spy.mockRestore();
});
