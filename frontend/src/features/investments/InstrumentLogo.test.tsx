import { fireEvent, render, screen } from "@testing-library/react";
import {
  GroupLogo,
  InstrumentLogo,
  logoLetter,
  logoTone,
} from "./InstrumentLogo";

test("a ticker always gets the same tone, and tickers spread over all six", () => {
  expect(logoTone("BTC")).toBe(logoTone("BTC"));
  expect(logoTone("btc")).toBe(logoTone("BTC"));
  const tones = new Set(
    [
      "BTC",
      "ETH",
      "AAPL",
      "MSFT",
      "SXR8",
      "VWCE",
      "EUNL",
      "NVD",
      "ABC",
      "GIX",
      "SOL",
      "ADA",
      "XRP",
      "IWDA",
      "0700",
    ].map(logoTone),
  );
  expect([...tones].sort()).toEqual([1, 2, 3, 4, 5, 6]);
});

test("the letter is the ticker's first letter or digit, else the name's", () => {
  expect(logoLetter({ symbol: "btc", name: "Bitcoin" })).toBe("B");
  expect(logoLetter({ symbol: "0700", name: "Tencent" })).toBe("0");
  expect(logoLetter({ symbol: "^.", name: "élan Fund" })).toBe("É");
});

test("no logo: the letter badge alone, and no request", () => {
  const { container } = render(
    <InstrumentLogo
      instrument={{
        id: "i-1",
        symbol: "GIX",
        name: "Global Index Fund",
        has_logo: false,
      }}
      size="md"
    />,
  );
  expect(container.querySelector("img")).toBe(null);
  const letter = screen.getByText("G");
  expect(letter).toHaveAttribute("aria-hidden", "true");
  // A tint with the body text on it, never a solid fill.
  expect(letter.parentElement!.className).toMatch(/bg-chart-\d\/20/);
  expect(letter.nextElementSibling!.className).toMatch(/ring-chart-\d\/50/);
  expect(letter.parentElement).toHaveClass("size-8", "rounded-full");
});

test("a logo is served by finpanel, fades in once loaded, and is silent beside the name", () => {
  const { container } = render(
    <InstrumentLogo
      instrument={{
        id: "i-1",
        symbol: "GIX",
        name: "Global Index Fund",
        has_logo: true,
      }}
      size="xs"
    />,
  );
  const img = container.querySelector("img")!;
  expect(img).toHaveAttribute(
    "src",
    "/api/v1/investments/instruments/i-1/logo",
  );
  expect(img).toHaveAttribute("alt", "");
  expect(img).toHaveAttribute("loading", "lazy");
  expect(img).toHaveAttribute("width", "20");
  expect(img).toHaveClass("opacity-0");
  fireEvent.load(img);
  expect(img).toHaveClass("opacity-100");
});

test("a logo that fails stays the letter, and is not asked for again this session", () => {
  const instrument = {
    id: "i-broken",
    symbol: "ABC",
    name: "Alpha Beta Corp",
    has_logo: true,
  };
  const first = render(<InstrumentLogo instrument={instrument} size="sm" />);
  fireEvent.error(first.container.querySelector("img")!);
  expect(first.container.querySelector("img")).toBe(null);
  expect(screen.getByText("A")).toBeInTheDocument();
  first.unmount();

  const again = render(<InstrumentLogo instrument={instrument} size="sm" />);
  expect(again.container.querySelector("img")).toBe(null);
});

test("a label makes it an image of its own", () => {
  render(
    <InstrumentLogo
      instrument={{ symbol: "GIX", name: "Global Index Fund" }}
      size="sm"
      label="Global Index Fund"
    />,
  );
  expect(
    screen.getByRole("img", { name: "Global Index Fund" }),
  ).toBeInTheDocument();
});

test("one badge given another listing starts over: the last one's load or failure never carries", () => {
  const listing = (id: string, symbol: string) => ({
    id,
    symbol,
    name: `${symbol} Fund`,
    has_logo: true,
  });
  const view = render(
    <InstrumentLogo instrument={listing("i-gone", "OLD")} size="sm" />,
  );
  fireEvent.error(view.container.querySelector("img")!);
  expect(view.container.querySelector("img")).toBe(null);

  // A failed first logo never hides the next one.
  view.rerender(
    <InstrumentLogo instrument={listing("i-next", "NXT")} size="sm" />,
  );
  const next = view.container.querySelector("img")!;
  expect(next).toHaveAttribute(
    "src",
    "/api/v1/investments/instruments/i-next/logo",
  );
  fireEvent.load(next);
  expect(next).toHaveClass("opacity-100");

  // A loaded logo never shows the next one at full opacity before it loads.
  view.rerender(
    <InstrumentLogo instrument={listing("i-third", "TRD")} size="sm" />,
  );
  expect(view.container.querySelector("img")).toHaveClass("opacity-0");
});

test("the large logo is 40px, for the donut's centre", () => {
  const { container } = render(
    <InstrumentLogo
      instrument={{ id: "i-1", symbol: "GIX", name: "Global Index Fund" }}
      size="lg"
    />,
  );
  expect(container.firstElementChild).toHaveClass("size-10");
  expect(screen.getByText("G")).toHaveClass("text-base");
});

test("Altcoins and Other have neutral marks of their own, silent for screen readers", () => {
  const { container } = render(
    <>
      <GroupLogo group="altcoins" size="xs" />
      <GroupLogo group="other" size="lg" />
    </>,
  );
  const [altcoins, other] = [...container.children];
  expect(altcoins).toHaveAttribute("aria-hidden", "true");
  expect(altcoins).toHaveClass(
    "size-5",
    "bg-surface-subtle",
    "text-text-muted",
  );
  expect(altcoins!.querySelector("svg")).toHaveClass("lucide-coins", "h-3");
  expect(other).toHaveClass("size-10");
  expect(other!.querySelector("svg")).toHaveClass("lucide-layers", "h-5");
});
