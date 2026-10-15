import { render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { summary } from "../fixtures";
import { SummaryCard } from "./SummaryCard";

beforeEach(() => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "H",
        base_currency: "EUR",
        locale: "pt-PT",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
      }),
    ),
  );
});

const show = (o: Parameters<typeof summary>[0]) =>
  render(
    <TestProviders>
      <SummaryCard summary={summary(o)} />
    </TestProviders>,
  );

test("totals carry a note while entries are uncategorised", async () => {
  show({
    spent: "1842.3000",
    income: "2950.0000",
    net: "1107.7000",
    booked: 58,
    sorted: 46,
    unsorted: 12,
    pending_count: 2,
    pending_total: "-84.2000",
  });
  expect(await screen.findByText("1842,30 €*")).toBeInTheDocument();
  expect(screen.getByText("+\u20601107,70 €*")).toBeInTheDocument();
  expect(
    screen.getByRole("progressbar", { name: "46 of 58 categorised" }),
  ).toHaveAttribute("aria-valuenow", "46");
  expect(
    screen.getByText(
      /\* Changes once the remaining 12 entries are categorised/,
    ),
  ).toBeInTheDocument();
  expect(screen.getByText(/84,20.*pending/)).toBeInTheDocument();
});

test("final totals carry no asterisk; other currencies and imports are called out", async () => {
  show({
    spent: "10.0000",
    booked: 3,
    sorted: 3,
    other_currency: 2,
    source: "imported",
  });
  expect(await screen.findByText("10,00 €")).toBeInTheDocument();
  expect(
    screen.getByText(/2 entries in other currencies are not included/),
  ).toBeInTheDocument();
  expect(screen.getByText("Imported")).toBeInTheDocument();
});

test("spent says how much is still waiting to be sorted", async () => {
  show({
    spent: "1842.3000",
    booked: 58,
    sorted: 46,
    unsorted: 12,
    unsorted_out_total: "2648.1800",
  });
  expect(
    await screen.findByText("+ 2648,18 € not yet categorised"),
  ).toBeInTheDocument();
});

test("nothing waiting, no not-yet-sorted line", async () => {
  show({ spent: "10.0000", booked: 3, sorted: 3 });
  expect(await screen.findByText("10,00 €")).toBeInTheDocument();
  expect(screen.queryByText(/not yet categorised/)).not.toBeInTheDocument();
});

test("net reads green above zero and red below, alongside its sign", async () => {
  const { unmount } = show({ net: "120.0000", booked: 3, sorted: 3 });
  expect(await screen.findByText("+\u2060120,00 €")).toHaveClass(
    "text-success",
  );
  unmount();
  show({ net: "-35.5000", booked: 3, sorted: 3 });
  expect(await screen.findByText("\u2212\u206035,50 €")).toHaveClass(
    "text-danger",
  );
});

describe("with Hide amounts on", () => {
  beforeEach(() => localStorage.setItem("finpanel.hideAmounts", "true"));
  afterEach(() => localStorage.removeItem("finpanel.hideAmounts"));

  test("every total blurs and is announced as hidden; counts stay readable", async () => {
    show({
      spent: "1842.3000",
      booked: 58,
      sorted: 46,
      unsorted: 12,
      unsorted_out_total: "2648.1800",
    });
    const spent = await screen.findByText("1842,30 €");
    expect(spent).toHaveAttribute("aria-hidden", "true");
    expect(spent).toHaveClass("blur-[0.4em]");
    expect(spent.nextElementSibling).toHaveClass("sr-only");
    expect(spent.nextElementSibling).toHaveTextContent("hidden");
    // The amount inside a sentence blurs too, the words around it do not.
    expect(screen.getByText("2648,18 €")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(screen.getByText(/not yet categorised/)).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: "46 of 58 categorised" }),
    ).toBeInTheDocument();
  });
});

test("on a phone Net keeps its sign with the number, and a figure too wide wraps rather than clips", async () => {
  show({ spent: "1842.3000", income: "2950.0000", net: "1107.7000" });
  // jsdom has no layout, so this pins the means. A word joiner after the sign removes the one
  // break opportunity in a figure ("+" then "€"); the half-width cells (Income, Net) are one
  // step smaller below sm and may break inside a figure only when it can't fit at all
  // (overflow-wrap: anywhere), instead of being clipped by the card.
  const net = (await screen.findByText(/^\+\u20601107,70 €$/)).closest("dd")!;
  const income = screen.getByText("2950,00 €").closest("dd")!;
  for (const half of [net, income]) {
    expect(half).toHaveClass(
      "text-xl",
      "sm:text-2xl",
      "[overflow-wrap:anywhere]",
    );
    expect(half).not.toHaveClass("whitespace-nowrap");
  }
  // Spent spans the card's width on a phone: the lead figure keeps its full size.
  const spent = screen.getByText("1842,30 €").closest("dd")!;
  expect(spent).toHaveClass("text-2xl");
  expect(spent).not.toHaveClass("text-xl");
});
