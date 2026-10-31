import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { GuidePanelHost } from "@/app/guide";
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

/**
 * The tab inside a router, on its page: the Kraken card reads its links (`?replaceKey=`) from
 * the URL, and the guides open beside it.
 */
function renderTab() {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <IntegrationsTab />
        <GuidePanelHost />
      </TestProviders>
    ),
  });
  window.history.replaceState(null, "", "/admin/integrations");
  render(<RouterProvider router={createRouter({ routeTree: rootRoute })} />);
}

function setUp() {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(schema)),
  );
  renderTab();
}

// jsdom computes no geometry, so "the two price providers sit side by side" is not
// observable here. What the old layout did was stack every group in a `flex flex-col`
// column with each group's fields queuing `flex-col`: this asserts the structural
// replacement instead - the tab body is a grid of full-width group cards, and within the
// "Price providers" card the two providers' fields sit in a two-column container rather than
// one under another.
test("tab body is an xl:grid-cols-2 grid with each group card spanning both columns", async () => {
  setUp();
  const ebCard = await screen.findByRole("region", {
    name: /enable banking/i,
  });
  const root = ebCard.parentElement!;
  expect(root.className).toContain("grid");
  expect(root.className).toContain("xl:grid-cols-2");

  expect(ebCard).toHaveClass("rounded-lg", "border", "bg-surface");
  expect(ebCard.className).toContain("xl:col-span-2");
  expect(ebCard.parentElement).toBe(root);

  const pricingCard = screen.getByRole("region", {
    name: /price providers/i,
  });
  expect(pricingCard).toHaveClass("rounded-lg", "border", "bg-surface");
  expect(pricingCard.className).toContain("xl:col-span-2");
  expect(pricingCard.parentElement).toBe(root);

  // Kraken's card, the tab's own, sits in the same grid and spans it too.
  const krakenCard = screen.getByRole("region", { name: "Kraken" });
  expect(krakenCard).toHaveClass("rounded-lg", "border", "bg-surface");
  expect(krakenCard.className).toContain("xl:col-span-2");
  expect(krakenCard.parentElement).toBe(root);
});

/**
 * A card's two columns, set by the card's own width (a container query on the card), not
 * the window's: a docked guide narrows the page, and the columns must follow.
 */
const TWO_COLUMNS = '[class*="[@container(min-width:48rem)]:grid-cols-2"]';
const isContainer = (el: Element) =>
  expect(el.className).toContain("[container-type:inline-size]");

test("the two price providers' fields sit in a grid container, not a stacked flex-col", async () => {
  setUp();
  const alphaInput = await screen.findByLabelText(/alpha vantage api key/i);
  const fieldsContainer = alphaInput.closest(TWO_COLUMNS)!;
  expect(fieldsContainer.className).toContain("grid");
  expect(fieldsContainer.className).not.toContain("flex-col");
  expect(fieldsContainer.className).not.toContain("xl:grid-cols-2");
  isContainer(screen.getByRole("region", { name: /price providers/i }));
  // Both providers' fields share the same grid container.
  const coingeckoInput = screen.getByLabelText(/coingecko api key/i);
  expect(coingeckoInput.closest(TWO_COLUMNS)).toBe(fieldsContainer);
});

// The Enable Banking card is prose and the guide's button left, App ID and actions right, with
// the "Signing key" section below, spanning the card.
test("Enable Banking card is a two-column grid with Signing key spanning both columns below the fields", async () => {
  setUp();
  const appIdInput = await screen.findByLabelText(/application id/i);
  const ebGrid = appIdInput.closest(TWO_COLUMNS) as HTMLElement;
  expect(ebGrid.className).toContain("grid");
  expect(ebGrid.className).not.toContain("xl:grid-cols-2");
  isContainer(screen.getByRole("region", { name: /enable banking/i }));

  const signingKey = within(ebGrid)
    .getByText("Signing key")
    .closest("details")!;
  // Spanning only beside a second column: in one, a span of 2 would add a column.
  expect(signingKey.className).toContain(
    "[@container(min-width:48rem)]:col-span-2",
  );
  expect(signingKey.className).not.toContain("xl:col-span-2");
  // A direct child of the same grid as the App ID field, not nested elsewhere.
  expect(signingKey.parentElement).toBe(ebGrid);
});

// The search items come first here on purpose: the cards must follow the tab's own group
// order (Enable Banking, Kraken, Price providers, Web search), not the order the server lists
// them in.
const searchItems = [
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
];

function setUpWithSearch() {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([...searchItems, ...schema]),
    ),
  );
  renderTab();
}

test("the cards follow the tab's group order, whatever order the schema lists them in", async () => {
  setUpWithSearch();
  await screen.findByRole("region", { name: "Web search" });
  expect(
    screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
  ).toEqual(["Enable Banking", "Kraken", "Price providers", "Web search"]);
  // Kraken's mark, as Enable Banking's, on its heading.
  const kraken = screen.getByRole("heading", { name: "Kraken", level: 2 });
  expect(within(kraken).getByTestId("provider-icon-kraken")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
});

test("the Web search card says what is sent and guides to a Brave key", async () => {
  setUpWithSearch();
  const card = await screen.findByRole("region", { name: "Web search" });
  expect(card).toHaveTextContent(/cleaned-up description/);
  const link = within(card).getByRole("link", {
    name: "Get a Brave Search API key",
  });
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("href", "https://brave.com/search/api/");
  // Its steps open beside the page, so the card keeps its height: nothing unfolds in it.
  expect(card.querySelector("details")).toBeNull();
  const user = userEvent.setup();
  await user.click(
    within(card).getByRole("button", {
      name: "Set up Brave Search: step by step",
    }),
  );
  const panel = screen.getByRole("complementary", {
    name: "Set up Brave Search",
  });
  expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
  expect(card.querySelector("details")).toBeNull();
  expect(
    within(card).getByLabelText("Brave Search API key (optional)"),
  ).toHaveAttribute("type", "password");
});

test("the note sits in the engine's column and the guide in the key's", async () => {
  setUpWithSearch();
  const card = await screen.findByRole("region", { name: "Web search" });
  const select = within(card).getByLabelText("Search engine");
  const key = within(card).getByLabelText("Brave Search API key (optional)");
  const columns = select.closest(TWO_COLUMNS)!;
  expect(key.closest(TWO_COLUMNS)).toBe(columns);
  const [engineColumn, keyColumn] = [...columns.children] as [
    HTMLElement,
    HTMLElement,
  ];
  expect(engineColumn).toContainElement(select);
  expect(engineColumn).toHaveTextContent(/cleaned-up description/);
  expect(keyColumn).toContainElement(key);
  expect(keyColumn).toHaveTextContent(/Get a Brave Search API key/);
  // Each column opens on a heading of the same look, so their tops line up: the button the
  // engine opens (an icon, not a brand), and Brave Search with Brave's mark.
  expect(engineColumn.firstElementChild).toHaveTextContent(/^Search button/);
  expect(
    within(engineColumn).queryByTestId(/^provider-icon-/),
  ).not.toBeInTheDocument();
  const braveHeader =
    within(keyColumn).getByText("Brave Search").parentElement!;
  expect(
    within(braveHeader).getByTestId("provider-icon-brave"),
  ).toBeInTheDocument();
  expect(braveHeader.className).toBe(
    within(engineColumn).getByText("Search button").parentElement!.className,
  );
  // Plain text, not headings: the tab's outline stays as it was.
  expect(
    within(card).queryByRole("heading", { level: 3 }),
  ).not.toBeInTheDocument();
  expect(keyColumn).not.toHaveTextContent(
    /cleaned-up description: card numbers/,
  );
});

test("choosing an engine and saving PUTs it", async () => {
  let put: unknown;
  server.use(
    http.put("/api/v1/settings/expenses.search_engine", async ({ request }) => {
      put = await request.json();
      return HttpResponse.json({
        ...searchItems[0],
        is_set: true,
        value: "duckduckgo",
      });
    }),
  );
  setUpWithSearch();
  const user = userEvent.setup();
  const card = await screen.findByRole("region", { name: "Web search" });
  const save = within(card).getByRole("button", { name: "Save" });
  expect(save).toBeDisabled();
  await user.selectOptions(
    within(card).getByLabelText("Search engine"),
    "duckduckgo",
  );
  expect(save).toBeEnabled();
  await user.click(save);
  await waitFor(() => expect(put).toEqual({ value: "duckduckgo" }));
});

test("the Kraken card shows even without an Enable Banking group, first", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(searchItems)),
  );
  renderTab();
  await screen.findByRole("region", { name: "Web search" });
  expect(
    screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
  ).toEqual(["Kraken", "Web search"]);
});

test("the Kraken card waits for the settings, so it doesn't move once they arrive", async () => {
  let release = () => {};
  const loaded = new Promise<void>((r) => (release = r));
  server.use(
    http.get("/api/v1/settings/schema", async () => {
      await loaded;
      return HttpResponse.json(schema);
    }),
  );
  renderTab();
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("region", { name: "Kraken" })).toBeNull();
  release();
  expect(
    await screen.findByRole("region", { name: "Kraken" }),
  ).toBeInTheDocument();
});
