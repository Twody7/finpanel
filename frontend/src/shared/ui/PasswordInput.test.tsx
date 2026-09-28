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

// A caller narrowing the field (e.g. `max-w-sm`) used to apply that class to the inner
// control while the eye button stayed positioned against the outer wrapper, so the eye
// detached from the now-narrower field and floated at the far right of the row.
test("a width class lands on the wrapper, keeping the reveal button adjacent to the field", () => {
  const { container } = render(
    <TestProviders>
      <PasswordInput label="Password" className="max-w-sm" />
    </TestProviders>,
  );
  const wrapper = container.querySelector("div.relative");
  expect(wrapper).toHaveClass("max-w-sm");

  const input = screen.getByLabelText(/^password/i);
  expect(input).not.toHaveClass("max-w-sm");
  expect(input).toHaveClass("w-full", "pr-10");
});
