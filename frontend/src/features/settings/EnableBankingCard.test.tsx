import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EnableBankingCard } from "./EnableBankingCard";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import type { SettingView } from "./useSettings";

const appId: SettingView = {
  key: "enable_banking.app_id",
  type: "string",
  is_secret: false,
  group: "enable_banking",
  label_key: "settings.eb.app_id",
  is_set: true,
  hint: null,
  value: "app-123",
};

function renderCard(item: SettingView = appId) {
  return render(
    <TestProviders>
      <EnableBankingCard
        appId={item}
        appIdField={<div>app-id-field</div>}
        privateKeyField={<div>private-key-field</div>}
        actions={<button type="button">Save</button>}
      />
    </TestProviders>,
  );
}

test("the certificate section only renders once the guide is opened", async () => {
  renderCard();
  expect(
    screen.queryByRole("button", { name: /generate key pair/i }),
  ).not.toBeInTheDocument();
  const user = userEvent.setup();
  await user.click(screen.getByText(/set up step by step/i));
  expect(
    await screen.findByRole("button", { name: /generate key pair/i }),
  ).toBeInTheDocument();
});

test("step 4 shows this install's concrete callback URL", async () => {
  renderCard();
  const user = userEvent.setup();
  await user.click(screen.getByText(/set up step by step/i));
  const expected = "https://finpanel.example/api/v1/banking/callback";
  expect(await screen.findByText(expected)).toBeInTheDocument();
});

test("the private key field is absent from the card face and only appears inside the advanced section", async () => {
  renderCard();
  expect(screen.queryByText("private-key-field")).not.toBeInTheDocument();
  const user = userEvent.setup();
  await user.click(screen.getByText(/set up step by step/i));
  expect(screen.queryByText("private-key-field")).not.toBeInTheDocument();
  await user.click(screen.getByText(/bring your own private key/i));
  expect(screen.getByText("private-key-field")).toBeInTheDocument();
});

test("the application ID field and connected badge are always visible below the guide", () => {
  renderCard();
  expect(screen.getByText("app-id-field")).toBeInTheDocument();
  expect(
    screen.getByText(/connected to application app-123/i),
  ).toBeInTheDocument();
});

// The badge sat in a flex-col column with no width cap of its own, so default
// align-items: stretch blew it out to the full column width (wider than the max-w-xl
// Application ID field above it). It must be wrapped so it keeps its intrinsic width
// instead - not fixed by adding items-start to the column, which would also collapse
// the stretched Application ID field beside it.
test("the connected badge is wrapped so it keeps its own width instead of stretching", () => {
  renderCard();
  const badge = screen.getByText(/connected to application app-123/i);
  expect(badge.parentElement).toHaveClass("w-fit");
});

test("no connected badge when the application ID is not set", () => {
  renderCard({ ...appId, is_set: false, value: null });
  expect(
    screen.queryByText(/connected to application/i),
  ).not.toBeInTheDocument();
});

test("points to the Accounts tab as the next step once an application ID is stored", () => {
  renderCard();
  // Otherwise the operator finishes setting up Enable Banking with no signal that
  // connecting an actual bank happens in a different tab.
  const link = screen.getByRole("link", {
    name: /connect your bank accounts/i,
  });
  expect(link).toHaveAttribute("href", "/admin/accounts");
});

test("no next-step link when the application ID is not set", () => {
  renderCard({ ...appId, is_set: false, value: null });
  expect(
    screen.queryByRole("link", { name: /connect your bank accounts/i }),
  ).not.toBeInTheDocument();
});

test("shows a signing key status line once a certificate exists", async () => {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json({
        certificate_pem:
          "-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END CERTIFICATE-----",
        fingerprint: "aa:bb:cc:dd",
      }),
    ),
  );
  renderCard();
  const user = userEvent.setup();
  await user.click(screen.getByText(/set up step by step/i));
  expect(
    await screen.findByText(
      /signing key: configured \(fingerprint aa:bb:cc:dd\)/i,
    ),
  ).toBeInTheDocument();
});

test("step 1 tells the user to copy the existing certificate when a key already exists", async () => {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json({
        certificate_pem:
          "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
        fingerprint: "aa:bb",
      }),
    ),
  );
  renderCard();
  await userEvent.setup().click(screen.getByText(/set up step by step/i));
  expect(
    await screen.findByText(/a key pair already exists for this instance/i),
  ).toBeInTheDocument();
  expect(
    screen.queryByText(/click generate key pair below/i),
  ).not.toBeInTheDocument();
});
