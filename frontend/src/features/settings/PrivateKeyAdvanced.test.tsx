import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PrivateKeyAdvanced } from "./PrivateKeyAdvanced";
import { TestProviders } from "@/test/providers";

test("the private key field is hidden until the advanced section is opened", async () => {
  render(
    <TestProviders>
      <PrivateKeyAdvanced>
        <div>private-key-field</div>
      </PrivateKeyAdvanced>
    </TestProviders>,
  );
  expect(screen.queryByText("private-key-field")).not.toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(screen.getByText(/bring your own private key/i));
  expect(screen.getByText("private-key-field")).toBeInTheDocument();
  expect(
    screen.getByText(/finpanel signs enable banking requests/i),
  ).toBeInTheDocument();
});
