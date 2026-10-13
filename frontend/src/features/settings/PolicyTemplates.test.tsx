import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PolicyTemplates } from "./PolicyTemplates";
import { TestProviders } from "@/test/providers";

function renderTemplates() {
  render(
    <TestProviders>
      <PolicyTemplates />
    </TestProviders>,
  );
  // userEvent.setup() replaces navigator.clipboard with its own stub, so spy after it.
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  return { user, writeText };
}

test("shows the privacy policy and terms texts under their labels", () => {
  renderTemplates();
  expect(screen.getByText("Privacy policy")).toBeInTheDocument();
  expect(screen.getByText("Terms")).toBeInTheDocument();
  expect(
    screen.getByText(/^finpanel is a personal, self-hosted finance panel/),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/^finpanel is a private, non-commercial tool/),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Edit them if your setup differs."),
  ).toBeInTheDocument();
});

test("copies the privacy policy text and says so", async () => {
  const { user, writeText } = renderTemplates();
  const text = screen.getByText(/^finpanel is a personal, self-hosted/);
  await user.click(
    screen.getByRole("button", { name: "Copy privacy policy text" }),
  );
  expect(writeText).toHaveBeenCalledWith(text.textContent);
  expect(
    await screen.findByText("Privacy policy text copied to clipboard."),
  ).toBeInTheDocument();
});

test("copies the terms text and says so", async () => {
  const { user, writeText } = renderTemplates();
  const text = screen.getByText(/^finpanel is a private, non-commercial/);
  await user.click(screen.getByRole("button", { name: "Copy terms text" }));
  expect(writeText).toHaveBeenCalledWith(text.textContent);
  expect(
    await screen.findByText("Terms text copied to clipboard."),
  ).toBeInTheDocument();
});

test("both Copy buttons keep the visible label Copy", () => {
  renderTemplates();
  const buttons = screen.getAllByRole("button", { name: /^copy/i });
  expect(buttons).toHaveLength(2);
  for (const b of buttons) expect(b).toHaveTextContent(/^Copy$/);
});
