import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CertificateSection } from "./CertificateSection";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

const certificate = {
  certificate_pem:
    "-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END CERTIFICATE-----",
  fingerprint: "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99",
};

test("clicking Generate calls the endpoint and renders the returned public key and fingerprint", async () => {
  server.use(
    http.post("/api/v1/settings/enable-banking/keypair", () =>
      HttpResponse.json(certificate),
    ),
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json(certificate),
    ),
  );
  render(
    <TestProviders>
      <CertificateSection />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /generate key pair/i }),
  );
  expect(
    await screen.findByDisplayValue(/BEGIN CERTIFICATE/),
  ).toBeInTheDocument();
  expect(screen.getByText(certificate.fingerprint)).toBeInTheDocument();
});

test("the copy button writes the public key PEM to the clipboard", async () => {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json(certificate),
    ),
  );
  render(
    <TestProviders>
      <CertificateSection />
    </TestProviders>,
  );
  // userEvent.setup() installs its own in-memory Clipboard stub on navigator.clipboard
  // (replacing anything already there), so spy on it only after setup() runs.
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(
    await screen.findByRole("button", { name: "Copy public certificate" }),
  );
  expect(writeText).toHaveBeenCalledWith(certificate.certificate_pem);
});

test("regenerating asks for confirmation before calling the endpoint again", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json(certificate),
    ),
    http.post("/api/v1/settings/enable-banking/keypair", () => {
      calls += 1;
      return HttpResponse.json(certificate);
    }),
  );
  render(
    <TestProviders>
      <CertificateSection />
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

test("a failed regenerate says so inside the still-open confirm dialog", async () => {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json(certificate),
    ),
    http.post("/api/v1/settings/enable-banking/keypair", () =>
      HttpResponse.json(
        { title: "Key generation failed", status: 500, detail: "Disk full" },
        { status: 500 },
      ),
    ),
  );
  render(
    <TestProviders>
      <CertificateSection />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /^regenerate$/i }),
  );
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: /^regenerate$/i }),
  );
  // It used to render behind the modal, invisible until the dialog was dismissed.
  expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
  expect(dialog).toHaveAttribute("open");
});

// Copy is what the person needs at this step; Regenerate is destructive but rare, so it is
// the quiet danger style, not a filled red button competing with Copy.
test("Regenerate is the quiet danger style, not a filled button", async () => {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json(certificate),
    ),
  );
  render(
    <TestProviders>
      <CertificateSection />
    </TestProviders>,
  );
  const regenerate = await screen.findByRole("button", {
    name: /^regenerate$/i,
  });
  expect(regenerate).toHaveClass("text-danger");
  expect(regenerate).not.toHaveClass("bg-danger");
});
