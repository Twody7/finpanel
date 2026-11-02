import { render, screen } from "@testing-library/react";
import { ProviderHeader, ProviderIcon } from "./ProviderIcon";
import { TestProviders } from "@/test/providers";

test.each([
  ["alpha_vantage", "Alpha Vantage"],
  ["coingecko", "CoinGecko"],
  ["enable_banking", "Enable Banking"],
  ["kraken", "Kraken"],
  ["brave", "Brave Search"],
] as const)("renders the %s icon with its name", (provider, name) => {
  render(
    <TestProviders>
      <ProviderHeader provider={provider} />
    </TestProviders>,
  );
  expect(screen.getByTestId(`provider-icon-${provider}`)).toBeInTheDocument();
  expect(screen.getByText(name)).toBeInTheDocument();
});

test.each(["kraken", "brave"] as const)(
  "the %s mark is the provider's own, embedded, and hidden from assistive tech",
  (provider) => {
    render(
      <TestProviders>
        <ProviderIcon provider={provider} size={20} />
      </TestProviders>,
    );
    const icon = screen.getByTestId(`provider-icon-${provider}`);
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("width", "20");
    // Embedded (the CSP allows data: images only), never fetched from the provider.
    expect(icon.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  },
);
