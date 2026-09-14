import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CallbackUrl } from "./CallbackUrl";
import { TestProviders } from "@/test/providers";

test("shows the callback URL for this install and copies it", async () => {
  render(
    <TestProviders>
      <CallbackUrl />
    </TestProviders>,
  );
  const expected = "https://finpanel.example/api/v1/banking/callback";
  expect(await screen.findByText(expected)).toBeInTheDocument();

  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(screen.getByRole("button", { name: /^copy$/i }));
  expect(writeText).toHaveBeenCalledWith(expected);
});
