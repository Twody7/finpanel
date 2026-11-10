import { render, screen, within } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { coinLine, overviewFixture } from "@/features/investments/fixtures";
import type { Overview } from "@/features/investments/api";
import { OwnedAccounts } from "./OwnedAccounts";

/** A wallet's worth line: its figure sits in a span of its own, so the line is matched whole. */
const holdsLine = (_: string, el: Element | null) =>
  !!el?.classList.contains("whitespace-nowrap") &&
  /^Holds .* in investments$/.test(el.textContent ?? "");

const account = {
  id: "w1",
  kind: "manual",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: "Mira's wallet",
  provider_name: null,
  product: null,
  iban_tail: null,
  currency: "EUR",
  manual_kind: "crypto_wallet",
  in_expenses: false,
  owner_child_id: "c-1",
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: null,
  last_sync_status: null,
  last_sync_error: null,
  archived_at: null,
  transaction_count: 0,
  balance: null,
};

function show(holdings: string, groups?: Overview["groups"]) {
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([
        account,
        {
          ...account,
          id: "m1",
          display_name: "Mira's jar",
          manual_kind: "cash",
          balance: null,
        },
      ]),
    ),
  );
  render(
    <OwnedAccounts
      overview={overviewFixture({
        ...(groups ? { groups } : {}),
        owned_accounts: [
          {
            account_id: "w1",
            display_name: "Mira's wallet",
            cash: null,
            holdings_value: holdings,
          },
          {
            account_id: "m1",
            display_name: "Mira's jar",
            cash: null,
            holdings_value: "0.00",
          },
        ],
      })}
    />,
    { wrapper: TestProviders },
  );
}

const itemOf = async (name: string) =>
  (await screen.findByText(name)).closest("li")!;

test("a child's crypto wallet shows what its coins are worth, never No balance yet", async () => {
  show("300.00");
  const item = await itemOf("Mira's wallet");
  expect(await within(item).findByText("Crypto wallet")).toBeInTheDocument();
  const line = within(item).getByText(holdsLine);
  expect(line).toHaveTextContent("Holds €300.00 in investments");
  expect(line).toHaveClass("text-sm", "text-text");
  expect(within(item).queryByText(/no balance yet/i)).not.toBeInTheDocument();
  // Another account in their name keeps its own wording.
  expect(
    within(await itemOf("Mira's jar")).getByText(/no balance yet/i),
  ).toBeInTheDocument();
});

test("an empty wallet says No coins yet", async () => {
  show("0.00");
  const item = await itemOf("Mira's wallet");
  expect(await within(item).findByText("No coins yet")).toHaveClass(
    "text-sm",
    "text-text-muted",
  );
  expect(within(item).queryByText(/no balance yet/i)).not.toBeInTheDocument();
});

test("Hide amounts blurs a wallet's worth", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    show("300.00");
    const item = await itemOf("Mira's wallet");
    // Once the accounts say it is a wallet.
    await within(item).findByText("Crypto wallet");
    const figure = within(item).getByText("€300.00");
    expect(figure).toHaveAttribute("aria-hidden", "true");
    expect(figure).toHaveClass("blur-[0.4em]");
  } finally {
    localStorage.removeItem("finpanel.hideAmounts");
  }
});

test("a wallet holding only unpriced coins says so, never No coins yet", async () => {
  show("0.00", [
    {
      kind: "crypto",
      value: "0.00",
      lines: [
        coinLine({
          price: null,
          value: null,
          accounts: [
            {
              account_id: "w1",
              display_name: "Mira's wallet",
              units: "5.0000000000",
              by_hand: true,
            },
          ],
        }),
      ],
    },
  ]);
  const item = await itemOf("Mira's wallet");
  expect(
    await within(item).findByText("Holds coins with no price yet"),
  ).toHaveClass("text-sm", "text-text-muted");
  expect(within(item).queryByText("No coins yet")).not.toBeInTheDocument();
});
