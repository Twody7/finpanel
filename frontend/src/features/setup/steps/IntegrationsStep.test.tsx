import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntegrationsStep } from "./IntegrationsStep";
import { GuidePanelHost } from "@/app/guide";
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

test("the wizard's Enable Banking guide opens in the side panel, on the environment choice", async () => {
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
      <GuidePanelHost />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", {
      name: "Set up Enable Banking: step by step",
    }),
  );
  const panel = screen.getByRole("complementary", {
    name: "Set up Enable Banking",
  });
  const group = await within(panel).findByRole("group", {
    name: "Which banks will you use?",
  });
  // A choice the person makes: nothing is picked for them.
  for (const radio of within(group).getAllByRole("radio"))
    expect(radio).not.toBeChecked();
});

test("the wizard leaves Web search out, even when the schema has its settings", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "expenses.search_engine",
          type: "string",
          is_secret: false,
          group: "search",
          label_key: "settings.search.engine",
          is_set: false,
          hint: null,
          value: "google",
          choices: ["google", "duckduckgo", "bing"],
        },
        {
          key: "search.brave_api_key",
          type: "string",
          is_secret: true,
          group: "search",
          label_key: "settings.search.brave_api_key",
          is_set: false,
          hint: null,
          value: null,
          choices: null,
        },
        ...schema,
      ]),
    ),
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
  await screen.findByRole("button", {
    name: "Set up Enable Banking: step by step",
  });
  expect(screen.queryByText("Web search")).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/search engine/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Brave/i)).not.toBeInTheDocument();
});
