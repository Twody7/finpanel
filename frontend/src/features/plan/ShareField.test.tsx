import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { ShareField } from "./ShareField";

const renderField = (props: { error?: string; hint?: string }) =>
  render(
    <TestProviders>
      <ShareField value="20" onChange={() => {}} {...props} />
    </TestProviders>,
  );

test("both controls point at the hint under the row", () => {
  renderField({ hint: "With this share, all shares add up to 100%." });
  const hint = screen.getByText("With this share, all shares add up to 100%.");
  expect(
    screen.getByRole("slider", { name: "Share in 5% steps" }),
  ).toHaveAttribute("aria-describedby", hint.id);
  expect(screen.getByLabelText(/^share$/i)).toHaveAttribute(
    "aria-describedby",
    hint.id,
  );
});

test("an error takes the hint's place; only the number points at it", () => {
  renderField({ hint: "A hint.", error: "Enter a share from 0 to 100." });
  expect(screen.queryByText("A hint.")).not.toBeInTheDocument();
  const error = screen.getByRole("alert");
  expect(screen.getByLabelText(/^share$/i)).toHaveAttribute(
    "aria-describedby",
    error.id,
  );
  const slider = screen.getByRole("slider", { name: "Share in 5% steps" });
  expect(slider).not.toHaveAttribute("aria-describedby");
  expect(slider).not.toHaveAttribute("aria-invalid");
});
