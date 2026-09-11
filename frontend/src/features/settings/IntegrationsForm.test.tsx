import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntegrationsForm } from "./IntegrationsForm";
import { TestProviders } from "@/test/providers";
import { ApiError } from "@/shared/api/errors";
import { server, http, HttpResponse } from "@/test/server";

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

test("secret shows badge and hint, saving sends only the changed key", async () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={onSave}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  // The private key row now lives inside the guide's advanced, "bring your own key"
  // section rather than on the card face - open both disclosures to reach it.
  await user.click(screen.getByText(/set up step by step/i));
  await user.click(screen.getByText(/bring your own private key/i));
  expect(screen.getByText(/configured/i)).toBeInTheDocument();
  expect(screen.getByText(/•••• ----/)).toBeInTheDocument();
  await user.type(screen.getByLabelText(/application id/i), "app-123");
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledWith("enable_banking.app_id", "app-123");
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
        onClear={vi.fn().mockResolvedValue(undefined)}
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

test("clearing a secret is confirmed first and reports a failure", async () => {
  const onClear = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError(500, "server-error", "Server error", "Storage unavailable"),
    );
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={onClear}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByText(/set up step by step/i));
  await user.click(screen.getByText(/bring your own private key/i));
  await user.click(screen.getByRole("button", { name: /^clear$/i }));
  expect(onClear).not.toHaveBeenCalled();
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /^clear$/i,
    }),
  );
  // A failed delete used to show nothing at all while the field still read "Configured".
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /storage unavailable/i,
  );
});

test("Test connection is hidden for a group with no registered probe", () => {
  server.use(
    http.get("/api/v1/settings/probes", () =>
      HttpResponse.json({ groups: [] }),
    ),
  );
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  expect(
    screen.queryByRole("button", { name: /test connection/i }),
  ).not.toBeInTheDocument();
});

test("Test connection shows and reports the result once a probe is registered for the group", async () => {
  server.use(
    http.get("/api/v1/settings/probes", () =>
      HttpResponse.json({ groups: ["enable_banking"] }),
    ),
  );
  const onProbe = vi.fn().mockResolvedValue({ status: "ok", detail: "" });
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={onProbe}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /test connection/i }),
  );
  expect(await screen.findByText(/^connected$/i)).toBeInTheDocument();
});
