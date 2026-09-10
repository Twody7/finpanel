import { render, screen } from "@testing-library/react";
import { ProviderHeader } from "./ProviderIcon";
import { TestProviders } from "@/test/providers";

test.each([
  ["alpha_vantage", "Alpha Vantage"],
  ["coingecko", "CoinGecko"],
  ["enable_banking", "Enable Banking"],
] as const)("renders the %s icon with its name", (provider, name) => {
  render(
    <TestProviders>
      <ProviderHeader provider={provider} />
    </TestProviders>,
  );
  expect(screen.getByTestId(`provider-icon-${provider}`)).toBeInTheDocument();
  expect(screen.getByText(name)).toBeInTheDocument();
});
