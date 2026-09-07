import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntegrationsForm } from "./IntegrationsForm";
import { TestProviders } from "@/test/providers";
import { ApiError } from "@/shared/api/errors";

const items = [
  {
    key: "enable_banking.app_id",
    type: "string",
    is_secret: false,
    group: "enable_banking",
    label_key: "settings.eb.app_id",
    is_set: false,
    hint: null,
    value: null,
  },
  {
    key: "enable_banking.private_key",
    type: "pem",
    is_secret: true,
    group: "enable_banking",
    label_key: "settings.eb.private_key",
    is_set: true,
    hint: "----",
    value: null,
  },
];

test("secret shows badge and hint, saving sends only the changed key, probe shows result", async () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onProbe = vi
    .fn()
    .mockResolvedValue({ status: "not_implemented", detail: "later" });
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={onSave}
        onClear={vi.fn()}
        onProbe={onProbe}
      />
    </TestProviders>,
  );
  expect(screen.getByText(/configured/i)).toBeInTheDocument();
  expect(screen.getByText(/•••• ----/)).toBeInTheDocument();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/application id/i), "app-123");
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledWith("enable_banking.app_id", "app-123");
  await user.click(screen.getByRole("button", { name: /test connection/i }));
  expect(await screen.findByText(/not implemented/i)).toBeInTheDocument();
});

test("shows the save error detail when onSave rejects", async () => {
  const onSave = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError(400, "bad-request", "Bad request", "must be a PEM block"),
    );
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={onSave}
        onClear={vi.fn()}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/application id/i), "app-123");
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /must be a pem block/i,
  );
});
