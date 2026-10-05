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
  const wrapper = container.firstElementChild;
  expect(wrapper).toHaveClass("max-w-sm");

  const input = screen.getByLabelText(/^password/i);
  expect(input).not.toHaveClass("max-w-sm");
  expect(input).toHaveClass("w-full", "pr-10");
});

// The eye used to sit at a fixed offset from the top of the whole field, label included,
// which put it a few pixels above the input's centre. Now it is positioned against a box
// that holds only the input and itself, and spans that box's full height.
test("the reveal button is centred on the input, not offset from the label", () => {
  render(
    <TestProviders>
      <PasswordInput label="Password" hint="At least 12 characters" />
    </TestProviders>,
  );
  const input = screen.getByLabelText(/^password/i);
  const toggle = screen.getByRole("button", { name: /show password/i });
  const box = toggle.parentElement;
  expect(box).toHaveClass("relative");
  expect(input.parentElement).toBe(box);
  expect(box).not.toContainElement(screen.getByText("Password"));
  expect(box).not.toContainElement(screen.getByText("At least 12 characters"));
  expect(toggle).toHaveClass("absolute", "inset-y-0", "w-8", "items-center");
  expect(toggle.className).not.toMatch(/top-\[/);
});
