import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EnableBankingCard } from "./EnableBankingCard";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const publicKey = {
  public_key_pem:
    "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END PUBLIC KEY-----",
  fingerprint: "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99",
};

test("clicking Generate calls the endpoint and renders the returned public key and fingerprint", async () => {
  server.use(
    http.post("/api/v1/settings/enable-banking/keypair", () =>
      HttpResponse.json(publicKey),
    ),
    http.get("/api/v1/settings/enable-banking/public-key", () =>
      HttpResponse.json(publicKey),
    ),
  );
  render(
    <TestProviders>
      <EnableBankingCard />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /generate key pair/i }),
  );
  expect(
    await screen.findByDisplayValue(/BEGIN PUBLIC KEY/),
  ).toBeInTheDocument();
  expect(screen.getByText(publicKey.fingerprint)).toBeInTheDocument();
});

test("the copy button writes the public key PEM to the clipboard", async () => {
  server.use(
    http.get("/api/v1/settings/enable-banking/public-key", () =>
      HttpResponse.json(publicKey),
    ),
  );
  render(
    <TestProviders>
      <EnableBankingCard />
    </TestProviders>,
  );
  // userEvent.setup() installs its own in-memory Clipboard stub on navigator.clipboard
  // (replacing anything already there), so spy on it only after setup() runs.
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(await screen.findByRole("button", { name: /^copy$/i }));
  expect(writeText).toHaveBeenCalledWith(publicKey.public_key_pem);
});

test("regenerating asks for confirmation before calling the endpoint again", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/settings/enable-banking/public-key", () =>
      HttpResponse.json(publicKey),
    ),
    http.post("/api/v1/settings/enable-banking/keypair", () => {
      calls += 1;
      return HttpResponse.json(publicKey);
    }),
  );
  render(
    <TestProviders>
      <EnableBankingCard />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /^regenerate$/i }),
  );
  expect(
    screen.getByText(/regenerating invalidates the application/i),
  ).toBeInTheDocument();
  expect(calls).toBe(0);
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: /^regenerate$/i }),
  );
  await vi.waitFor(() => expect(calls).toBe(1));
});
