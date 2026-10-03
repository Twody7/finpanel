import { render, screen, within } from "@testing-library/react";
import { IntegrationsTab } from "./IntegrationsTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const schema = [
  {
    key: "enable_banking.app_id",
    type: "string",
    is_secret: false,
    group: "enable_banking",
    label_key: "settings.eb.app_id",
    is_set: true,
    hint: null,
    value: "23184e4d-5bd2-47fd-9c8e-000000000000",
  },
  {
    key: "enable_banking.private_key",
    type: "pem",
    is_secret: true,
    group: "enable_banking",
    label_key: "settings.eb.private_key",
    is_set: false,
    hint: "----",
    value: null,
  },
  {
    key: "pricing.alpha_vantage.api_key",
    type: "string",
    is_secret: true,
    group: "pricing",
    label_key: "settings.pricing.alpha_vantage",
    is_set: false,
    hint: null,
    value: null,
  },
  {
    key: "pricing.coingecko.api_key",
    type: "string",
    is_secret: true,
    group: "pricing",
    label_key: "settings.pricing.coingecko",
    is_set: false,
    hint: null,
    value: null,
  },
];

function setUp() {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(schema)),
  );
  return render(
    <TestProviders>
      <IntegrationsTab />
    </TestProviders>,
  );
}

// jsdom computes no geometry, so "the two price providers sit side by side" is not
// observable here. What the old layout did was stack every group in a `flex flex-col`
// column with each group's fields queuing `flex-col`: this asserts the structural
// replacement instead - the tab body is a grid of full-width group cards, and within the
// "Price providers" card the two providers' fields sit in an `xl:grid-cols-2` container
// rather than one under another.
test("tab body is an xl:grid-cols-2 grid with each group card spanning both columns", async () => {
  const { container } = setUp();
  const root = container.firstElementChild as HTMLElement;
  expect(root.className).toContain("grid");
  expect(root.className).toContain("xl:grid-cols-2");

  const ebCard = await screen.findByRole("region", {
    name: /enable banking/i,
  });
  expect(ebCard).toHaveClass("rounded-lg", "border", "bg-surface");
  expect(ebCard.className).toContain("xl:col-span-2");
  expect(ebCard.parentElement).toBe(root);

  const pricingCard = screen.getByRole("region", {
    name: /price providers/i,
  });
  expect(pricingCard).toHaveClass("rounded-lg", "border", "bg-surface");
  expect(pricingCard.className).toContain("xl:col-span-2");
  expect(pricingCard.parentElement).toBe(root);
});

test("the two price providers' fields sit in a grid container, not a stacked flex-col", async () => {
  setUp();
  const alphaInput = await screen.findByLabelText(/alpha vantage api key/i);
  const fieldsContainer = alphaInput.closest(".xl\\:grid-cols-2")!;
  expect(fieldsContainer.className).toContain("grid");
  expect(fieldsContainer.className).toContain("xl:grid-cols-2");
  expect(fieldsContainer.className).not.toContain("flex-col");
  // Both providers' fields share the same grid container.
  const coingeckoInput = screen.getByLabelText(/coingecko api key/i);
  expect(coingeckoInput.closest(".xl\\:grid-cols-2")).toBe(fieldsContainer);
});

// The report requires the Enable Banking card itself to be prose-left / (App ID + actions)
// right, with the "Set up step by step" guide moved below, spanning the card - not sitting
// between the prose and the field as it did before this change.
test("Enable Banking card is a two-column grid with the guide spanning both columns below the fields", async () => {
  setUp();
  const appIdInput = await screen.findByLabelText(/application id/i);
  const ebGrid = appIdInput.closest(".xl\\:grid-cols-2") as HTMLElement;
  expect(ebGrid.className).toContain("grid");
  expect(ebGrid.className).toContain("xl:grid-cols-2");

  const guide = within(ebGrid)
    .getByText(/set up step by step/i)
    .closest("details")!;
  expect(guide.className).toContain("xl:col-span-2");
  // The guide is a direct child of the same grid as the App ID field, not nested elsewhere.
  expect(guide.parentElement).toBe(ebGrid);
});
