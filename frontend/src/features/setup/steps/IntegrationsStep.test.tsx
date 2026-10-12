import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntegrationsStep } from "./IntegrationsStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const schema = [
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
    is_set: false,
    hint: null,
    value: null,
  },
];

test("the wizard's Enable Banking guide opens on the environment choice", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(schema)),
  );
  render(
    <TestProviders>
      <IntegrationsStep
        onDone={() => {}}
        onSkip={() => {}}
        onFinishLater={() => {}}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByText(/set up step by step/i));
  expect(
    screen.getByRole("group", {
      name: "Which kind of application are you creating?",
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Production" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Sandbox" })).not.toBeChecked();
});
