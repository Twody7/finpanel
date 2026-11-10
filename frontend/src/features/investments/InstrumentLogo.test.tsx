import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { cachedLogoShape, loadLogoShape, type LogoShape } from "./logoShape";
import { Boxes } from "lucide-react";
import {
  GroupLogo,
  IconBadge,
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
  // One flat badge: no ring, and nothing drawn over it.
  expect(letter.parentElement!.className).not.toMatch(/ring/);
  expect(letter.nextElementSibling).toBe(null);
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

test("Altcoins and Other have neutral marks of their own, with no ring, silent for screen readers", () => {
  const { container } = render(
    <>
      <GroupLogo group="altcoins" size="xs" />
      <GroupLogo group="other" size="lg" />
    </>,
  );
  const [altcoins, other] = [...container.children];
  expect(altcoins).toHaveAttribute("aria-hidden", "true");
  expect(altcoins).toHaveClass("size-5", "bg-border", "text-text-muted");
  expect(altcoins!.className).not.toMatch(/ring/);
  expect(altcoins!.querySelector("svg")).toHaveClass("lucide-coins", "h-3");
  expect(other).toHaveClass("size-10");
  expect(other!.querySelector("svg")).toHaveClass("lucide-layers", "h-5");
});

test("an icon badge takes its slice's tint with the body text, or is neutral", () => {
  const { container } = render(
    <>
      <IconBadge icon={Boxes} tint="bg-chart-1/20" size="xs" />
      <IconBadge icon={Boxes} size="lg" />
    </>,
  );
  const [tinted, neutral] = [...container.children];
  expect(tinted).toHaveClass(
    "size-5",
    "rounded-full",
    "bg-chart-1/20",
    "text-text",
  );
  expect(tinted!.querySelector("svg")).toHaveClass("h-3", "w-3");
  expect(neutral).toHaveClass("size-10", "bg-border", "text-text-muted");
  expect(neutral!.querySelector("svg")).toHaveClass("h-5", "w-5");
  for (const badge of [tinted, neutral])
    expect(badge!.className).not.toMatch(/ring/);
});

describe("the logo's edge (charts UX spec §1)", () => {
  const listing = (id: string) => ({
    id,
    symbol: "GIX",
    name: "Global Index Fund",
    has_logo: true,
  });
  const shaped = (shape: Omit<LogoShape, "src">) => {
    const of = (url: string) => ({
      ...shape,
      src: `data:image/png;base64,${url}`,
    });
    vi.mocked(cachedLogoShape).mockImplementation(of);
    vi.mocked(loadLogoShape).mockImplementation(async (url) => of(url));
  };
  afterEach(() => {
    const stored = (url: string) => ({
      kind: "mark" as const,
      light: false,
      src: url,
    });
    vi.mocked(cachedLogoShape).mockImplementation(stored);
    vi.mocked(loadLogoShape).mockImplementation(async (url) => stored(url));
  });

  test("the tint shows only while the letter does; once loaded, no tint and no ring", () => {
    const { container } = render(
      <InstrumentLogo instrument={listing("i-edge-1")} size="md" />,
    );
    const circle = container.firstElementChild!;
    expect(circle.className).toMatch(/bg-chart-\d\/20/);
    fireEvent.load(container.querySelector("img")!);
    expect(circle.className).not.toMatch(/bg-chart/);
    // Nothing is drawn over the image: the letter, then the image, and no ring span.
    expect(circle.children).toHaveLength(2);
    expect(circle.lastElementChild!.tagName).toBe("IMG");
    expect(container.innerHTML).not.toMatch(/ring-inset/);
  });

  test("a mark (and the stored file, when it couldn't be read) sits padded on a light plate, with a hairline in the light theme", () => {
    const { container } = render(
      <InstrumentLogo instrument={listing("i-edge-2")} size="md" />,
    );
    const img = container.querySelector("img")!;
    expect(img).toHaveAttribute(
      "src",
      "/api/v1/investments/instruments/i-edge-2/logo",
    );
    expect(img).toHaveClass(
      "object-contain",
      "p-[5px]",
      "bg-surface",
      "dark:bg-text",
    );
    fireEvent.load(img);
    expect(container.firstElementChild).toHaveClass(
      "ring-1",
      "ring-border-strong",
      "dark:ring-0",
    );
  });

  test("a logo that fills its file fills the circle: no plate, no padding, no hairline", () => {
    shaped({ kind: "full", light: false });
    const { container } = render(
      <InstrumentLogo instrument={listing("i-edge-3")} size="lg" />,
    );
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toMatch(/^data:image\/png/);
    expect(img).toHaveClass("object-cover", "size-full");
    expect(img.className).not.toMatch(/bg-|p-/);
    fireEvent.load(img);
    expect(container.firstElementChild!.className).not.toMatch(/ring/);
  });

  test("a white full logo keeps the light theme's hairline; a white mark sits on navy without one", () => {
    shaped({ kind: "full", light: true });
    const full = render(
      <InstrumentLogo instrument={listing("i-edge-4")} size="sm" />,
    );
    fireEvent.load(full.container.querySelector("img")!);
    expect(full.container.firstElementChild).toHaveClass(
      "ring-1",
      "dark:ring-0",
    );
    full.unmount();

    shaped({ kind: "mark", light: true });
    const mark = render(
      <InstrumentLogo instrument={listing("i-edge-5")} size="xs" />,
    );
    const img = mark.container.querySelector("img")!;
    expect(img).toHaveClass("bg-brand-navy", "p-[3px]");
    fireEvent.load(img);
    expect(mark.container.firstElementChild!.className).not.toMatch(/ring/);
  });

  test("the shape is worked out first: until then, the letter alone", async () => {
    vi.mocked(cachedLogoShape).mockReturnValue(undefined);
    let resolve: (s: LogoShape) => void = () => {};
    vi.mocked(loadLogoShape).mockReturnValue(
      new Promise<LogoShape>((r) => {
        resolve = r;
      }),
    );
    const { container } = render(
      <InstrumentLogo instrument={listing("i-edge-6")} size="md" />,
    );
    expect(container.querySelector("img")).toBe(null);
    expect(loadLogoShape).toHaveBeenCalledWith(
      "/api/v1/investments/instruments/i-edge-6/logo",
    );
    resolve({ kind: "full", light: false, src: "data:image/png;base64,AA" });
    await waitFor(() =>
      expect(container.querySelector("img")).toHaveAttribute(
        "src",
        "data:image/png;base64,AA",
      ),
    );
  });
});
