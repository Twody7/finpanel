import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PasswordInput } from "./PasswordInput";
import { TestProviders } from "@/test/providers";

test("eye button toggles between hidden and visible text", async () => {
  render(
    <TestProviders>
      <PasswordInput label="Password" defaultValue="s3cret-Value!" />
    </TestProviders>,
  );
  const input = screen.getByLabelText(/^password/i);
  expect(input).toHaveAttribute("type", "password");
  const toggle = screen.getByRole("button", { name: /show password/i });
  expect(toggle).toHaveAttribute("aria-pressed", "false");

  await userEvent.setup().click(toggle);
  expect(input).toHaveAttribute("type", "text");
  expect(
    screen.getByRole("button", { name: /hide password/i }),
  ).toHaveAttribute("aria-pressed", "true");
});
