import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GuidePanelHost, type ShortGuideId } from "@/app/guide";
import { SHORT_GUIDES } from "@/app/shortGuides";
import { TestProviders } from "@/test/providers";
import { ShortGuideButton } from "./ShortGuideButton";

/** A page with the guide's button and the fields its "Go to the key field" looks for. */
function show(id: ShortGuideId) {
  render(
    <TestProviders>
      <main id="content" tabIndex={-1}>
        <ShortGuideButton guide={SHORT_GUIDES[id]} />
        <input
          id="setting-pricing.coingecko.api_key"
          aria-label="CoinGecko API key"
        />
        <input data-guide-target="kraken" aria-label="API key" />
      </main>
      <GuidePanelHost />
    </TestProviders>,
  );
  return userEvent.setup();
}

async function open(id: ShortGuideId, button: string, title: string) {
  const user = show(id);
  await user.click(screen.getByRole("button", { name: button }));
  return { user, panel: screen.getByRole("complementary", { name: title }) };
}

test("every step at once, numbered, in the copy's words; no Next, no footer", async () => {
  const { panel } = await open(
    "coingecko",
    "Set up CoinGecko: step by step",
    "Set up CoinGecko",
  );
  const steps = within(panel).getByRole("list", { name: "Setup steps" });
  expect(steps.tagName).toBe("OL");
  const items = within(steps).getAllByRole("listitem");
  // The disc is for the eye (the list numbers them); the words follow.
  expect(items.map((li) => li.querySelector("p")!.textContent)).toEqual([
    "Choose the free Demo plan and create an account",
    "Developer dashboard›, thenAdd New Key›, thencopy it",
    "Paste it in CoinGecko API key, then Save",
  ]);
  // The only buttons: close, and the last step's way to the field.
  expect(
    within(panel)
      .getAllByRole("button")
      .map((b) => b.textContent || b.getAttribute("aria-label")),
  ).toEqual(["Close the guide", "Go to the key field"]);
  expect(within(items[2]!).getByRole("button")).toHaveTextContent(
    "Go to the key field",
  );
});

test("a guide with no screenshots shows no placeholder, and no full guide link without one", async () => {
  const { panel } = await open(
    "coingecko",
    "Set up CoinGecko: step by step",
    "Set up CoinGecko",
  );
  expect(within(panel).queryByRole("img")).toBeNull();
  expect(within(panel).queryByText("Screenshot not available")).toBeNull();
  expect(within(panel).queryByRole("link", { name: "Full guide" })).toBeNull();
});

test("step 1 carries the provider's link, opening in a new tab", async () => {
  const { panel } = await open(
    "coingecko",
    "Set up CoinGecko: step by step",
    "Set up CoinGecko",
  );
  const [first] = within(panel).getAllByRole("listitem");
  const link = within(first!).getByRole("link", {
    name: "Create a free CoinGecko Demo key",
  });
  expect(link).toHaveAttribute(
    "href",
    "https://www.coingecko.com/en/api/pricing",
  );
  expect(link).toHaveAttribute("target", "_blank");
  expect(link.getAttribute("rel")).toMatch(/noopener/);
});

test("screenshots sit full width under their step's words, with no caption, and enlarge on click", async () => {
  const { user, panel } = await open(
    "kraken",
    "Set up Kraken: step by step",
    "Set up Kraken",
  );
  const [first] = within(panel).getAllByRole("listitem");
  const shot = within(first!).getByRole("button", {
    name: "Enlarge screenshot: Kraken: profile icon at the top right, Settings, Connections & API, Create API key",
  });
  expect(shot).toHaveClass("w-full");
  expect(panel.querySelector("figcaption")).toBeNull();
  expect(
    within(panel).getByRole("link", { name: "Full guide" }),
  ).toHaveAttribute(
    "href",
    expect.stringMatching(/docs\/guides\/kraken\.md#create-a-read-only-key$/),
  );
  await user.click(shot);
  expect(
    screen.getByRole("dialog", {
      name: "Kraken: profile icon at the top right, Settings, Connections & API, Create API key",
    }),
  ).toBeInTheDocument();
});

test("a screenshot that fails to load shows the placeholder", async () => {
  const { panel } = await open(
    "kraken",
    "Set up Kraken: step by step",
    "Set up Kraken",
  );
  const [first] = within(panel).getAllByRole("listitem");
  fireEvent.error(first!.querySelector("img")!);
  expect(
    within(first!).getByRole("img", {
      name: "Kraken: profile icon at the top right, Settings, Connections & API, Create API key",
    }),
  ).toHaveTextContent("Screenshot not available");
});

test("Go to the key field closes the panel and lands on the field", async () => {
  const { user, panel } = await open(
    "coingecko",
    "Set up CoinGecko: step by step",
    "Set up CoinGecko",
  );
  await user.click(
    within(panel).getByRole("button", { name: "Go to the key field" }),
  );
  expect(screen.queryByRole("complementary")).toBeNull();
  await waitFor(() =>
    expect(screen.getByLabelText("CoinGecko API key")).toHaveFocus(),
  );
});

test("with no field on the page, Go to the key field closes back to the guide's button", async () => {
  const { user, panel } = await open(
    "brave",
    "Set up Brave Search: step by step",
    "Set up Brave Search",
  );
  await user.click(
    within(panel).getByRole("button", { name: "Go to the key field" }),
  );
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Set up Brave Search: step by step" }),
  ).toHaveFocus();
});

test("docked, the guide's button clicked again hides the guide", async () => {
  const { user } = await open(
    "coingecko",
    "Set up CoinGecko: step by step",
    "Set up CoinGecko",
  );
  const entry = screen.getByRole("button", { name: "Hide guide" });
  await user.click(entry);
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(entry).toHaveFocus();
  expect(entry).toHaveAccessibleName("Set up CoinGecko: step by step");
  expect(entry).toHaveAttribute("aria-expanded", "false");
});

test("Esc in the docked panel closes it and puts focus back on the guide's button", async () => {
  const { user, panel } = await open(
    "alpha-vantage",
    "Set up Alpha Vantage: step by step",
    "Set up Alpha Vantage",
  );
  expect(
    within(panel).getByRole("button", { name: "Close the guide" }),
  ).toHaveFocus();
  // Docked beside the card, its button now hides the guide.
  expect(screen.getByRole("button", { name: "Hide guide" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Set up Alpha Vantage: step by step" }),
  ).toHaveFocus();
});
