import { render, screen, within } from "@testing-library/react";
import { delay } from "msw";
import userEvent from "@testing-library/user-event";
import { GuidePanelHost } from "@/app/guide";
import { EnableBankingCard } from "./EnableBankingCard";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";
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

function withCertificate() {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json({
        certificate_pem:
          "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
        fingerprint: "aa:bb",
      }),
    ),
  );
}

/** Renders the card and opens "Set up step by step". */
async function openGuide() {
  renderCard();
  const user = userEvent.setup();
  await user.click(screen.getByText(/set up step by step/i));
  return user;
}

/** The numbered steps of the opened guide. */
function guideSteps() {
  return within(
    screen.getByRole("list", {
      name: "Steps in the Enable Banking control panel",
    }),
  ).getAllByRole("listitem");
}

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

test("step 3 shows this install's concrete callback URL", async () => {
  await openGuide();
  const expected = "https://finpanel.example/api/v1/banking/callback";
  const items = guideSteps();
  expect(await within(items[2]!).findByText(expected)).toBeInTheDocument();
  expect(within(items[3]!).queryByText(expected)).not.toBeInTheDocument();
  // Names where the new address goes, not "here" (which reads as finpanel).
  expect(items[2]).toHaveTextContent(
    /add the new callback URL to the application's "Allowed redirect URLs" too/,
  );
  expect(items[2]).toHaveTextContent(/open the ⋮ menu and choose "Edit"/);
  // The panel's own field placeholders, quoted verbatim.
  expect(items[2]).toHaveTextContent(/"Application name"/);
  expect(items[2]).toHaveTextContent(
    /"Allowed redirect URLs \(one per line\)"/,
  );
});

test("the private key field is absent from the card face and only appears inside the advanced section", async () => {
  renderCard();
  expect(screen.queryByText("private-key-field")).not.toBeInTheDocument();
  const user = userEvent.setup();
  await user.click(screen.getByText(/set up step by step/i));
  expect(screen.queryByText("private-key-field")).not.toBeInTheDocument();
  await user.click(
    screen.getByText(/bring your own private key/i, { selector: "summary" }),
  );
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

test("step 5 tells the user to copy the existing certificate when a key already exists", async () => {
  withCertificate();
  await openGuide();
  const step5 = guideSteps()[4]!;
  expect(
    await within(step5).findByText(/^copy the public certificate below/i),
  ).toBeInTheDocument();
  expect(
    within(step5).queryByText(/click "generate key pair"/i),
  ).not.toBeInTheDocument();
});

test("step 5 tells the user to generate a key pair when none exists", async () => {
  await openGuide();
  const step5 = guideSteps()[4]!;
  expect(
    await within(step5).findByRole("button", { name: /generate key pair/i }),
  ).toBeInTheDocument();
  expect(
    within(step5).getByText(/^click "generate key pair" below/i),
  ).toBeInTheDocument();
});

test("the certificate sits in step 5 and says it isn't the browser's HTTPS certificate", async () => {
  withCertificate();
  await openGuide();
  const step5 = guideSteps()[4]!;
  expect(
    await within(step5).findByRole("button", {
      name: "Copy public certificate",
    }),
  ).toBeInTheDocument();
  expect(
    within(step5).getByText(/isn't the https certificate your browser checks/i),
  ).toBeInTheDocument();
});

test("the guide opens with Production chosen and lists seven steps, ending with activation", async () => {
  await openGuide();
  expect(screen.getByRole("radio", { name: "Production" })).toBeChecked();
  const items = guideSteps();
  expect(items).toHaveLength(7);
  expect(items[6]).toHaveTextContent(/click "Link accounts"/);
  expect(items[6]).toHaveTextContent(/you don't need "Request unrestriction"/);
});

test("Production quotes the four extra fields the control panel asks for", async () => {
  await openGuide();
  const step3 = guideSteps()[2]!;
  for (const field of [
    '"Application description"',
    '"Email for data protection matters"',
    '"Privacy URL of the application"',
    '"Terms URL of the application"',
  ]) {
    expect(step3).toHaveTextContent(field);
  }
  expect(step3).toHaveTextContent(/sends data-protection notices/);
});

test("choosing Sandbox drops the activation step and the policy texts; Production brings them back", async () => {
  const user = await openGuide();
  await user.click(screen.getByRole("radio", { name: "Sandbox" }));
  const items = guideSteps();
  expect(items).toHaveLength(6);
  expect(screen.queryByText(/link accounts/i)).not.toBeInTheDocument();
  expect(
    screen.queryByText(/email for data protection matters/i),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Copy privacy policy text" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Copy terms text" }),
  ).not.toBeInTheDocument();
  expect(items[0]).toHaveTextContent(/click "Sandbox"/);

  await user.click(screen.getByRole("radio", { name: "Production" }));
  expect(guideSteps()).toHaveLength(7);
  expect(guideSteps()[0]).toHaveTextContent(/click "Production"/);
  expect(
    screen.getByRole("button", { name: "Copy privacy policy text" }),
  ).toBeInTheDocument();
});

test("step 4 says to skip it, and the guide shows no openssl command", async () => {
  await openGuide();
  const step4 = guideSteps()[3]!;
  expect(step4).toHaveTextContent(
    /skip step 4\. don't run the openssl commands it shows\./i,
  );
  const guide = screen.getByText(/set up step by step/i).closest("details")!;
  expect(guide.textContent).not.toMatch(/openssl (genrsa|req)/i);
});

test("Production with an http:// callback URL warns that it needs https", async () => {
  server.use(
    http.get("/api/v1/banking/callback-url", () =>
      HttpResponse.json({
        url: "http://localhost:8080/api/v1/banking/callback",
      }),
    ),
  );
  const user = await openGuide();
  const title = await screen.findByText("Production needs an https address");
  const alert = title.closest('[role="status"]')!;
  expect(alert).not.toBeNull();
  expect(alert).toHaveTextContent(/FINPANEL_PUBLIC_URL/);
  expect(alert).toHaveTextContent(/"Reverse proxy and TLS"/);
  // "restart" invited `docker compose restart`, which doesn't re-read .env.
  expect(alert).toHaveTextContent(/run "docker compose up -d" again/);
  expect(alert).not.toHaveTextContent(/restart/i);

  await user.click(screen.getByRole("radio", { name: "Sandbox" }));
  expect(
    screen.queryByText("Production needs an https address"),
  ).not.toBeInTheDocument();
});

test("no https warning when the callback URL is already https", async () => {
  await openGuide();
  expect(
    await screen.findByText("https://finpanel.example/api/v1/banking/callback"),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("Production needs an https address"),
  ).not.toBeInTheDocument();
});

test("no https warning while the callback URL is loading", async () => {
  server.use(
    http.get("/api/v1/banking/callback-url", async () => {
      await delay("infinite");
      return HttpResponse.json({
        url: "http://localhost:8080/api/v1/banking/callback",
      });
    }),
  );
  await openGuide();
  expect(screen.getByRole("radio", { name: "Production" })).toBeChecked();
  expect(
    screen.queryByText("Production needs an https address"),
  ).not.toBeInTheDocument();
});

test("no https warning when the callback URL can't be read", async () => {
  server.use(
    http.get("/api/v1/banking/callback-url", () =>
      problem(500, "server_error"),
    ),
  );
  await openGuide();
  // The callback step's own error shows; the guide doesn't guess at https.
  expect(
    await screen.findByText(/could not read your callback url/i),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("Production needs an https address"),
  ).not.toBeInTheDocument();
});

test("the privacy and terms Copy buttons copy exactly the text shown, and say so", async () => {
  const user = await openGuide();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  const step3 = guideSteps()[2]!;

  const privacy = within(step3).getByText(
    /^finpanel is a personal, self-hosted/,
  );
  await user.click(
    within(step3).getByRole("button", { name: "Copy privacy policy text" }),
  );
  expect(writeText).toHaveBeenLastCalledWith(privacy.textContent);
  expect(
    await screen.findByText("Privacy policy text copied to clipboard."),
  ).toBeInTheDocument();

  const terms = within(step3).getByText(
    /^finpanel is a private, non-commercial/,
  );
  await user.click(
    within(step3).getByRole("button", { name: "Copy terms text" }),
  );
  expect(writeText).toHaveBeenLastCalledWith(terms.textContent);
  expect(
    await screen.findByText("Terms text copied to clipboard."),
  ).toBeInTheDocument();
});

test("all four Copy buttons have distinct accessible names", async () => {
  withCertificate();
  await openGuide();
  await screen.findByRole("button", { name: "Copy public certificate" });
  await screen.findByText("https://finpanel.example/api/v1/banking/callback");
  const names = screen
    .getAllByRole("button", { name: /^copy/i })
    .map((b) => b.getAttribute("aria-label"));
  expect(names).toHaveLength(4);
  expect(new Set(names)).toEqual(
    new Set([
      "Copy callback URL",
      "Copy public certificate",
      "Copy privacy policy text",
      "Copy terms text",
    ]),
  );
});

test("the environment choice is a radio group with a legend, and arrow keys change it", async () => {
  const user = await openGuide();
  const group = screen.getByRole("group", {
    name: "Which kind of application are you creating?",
  });
  const production = within(group).getByRole("radio", { name: "Production" });
  const sandbox = within(group).getByRole("radio", { name: "Sandbox" });
  production.focus();
  await user.keyboard("{ArrowDown}");
  expect(sandbox).toBeChecked();
  expect(guideSteps()).toHaveLength(6);
});

test("the step list is named for the control panel it mirrors", async () => {
  await openGuide();
  expect(
    screen.getByRole("list", {
      name: "Steps in the Enable Banking control panel",
    }),
  ).toBeInTheDocument();
});

test("on a fresh install, nothing claims the key pair is already made", async () => {
  await openGuide();
  // No certificate yet: step 5's "Generate key pair" is what makes the key.
  const step5 = guideSteps()[4]!;
  expect(
    await within(step5).findByRole("button", { name: /generate key pair/i }),
  ).toBeInTheDocument();
  const guide = screen.getByText(/set up step by step/i).closest("details")!;
  expect(guide.textContent).not.toMatch(/already made/i);
  expect(guideSteps()[1]).toHaveTextContent(
    /makes its own key \(see step 5\)/i,
  );
});

test("step 5 quotes the panel's label without a doubled full stop", async () => {
  await openGuide();
  const step5 = guideSteps()[4]!;
  expect(step5).toHaveTextContent(
    'under step 5 ("Put your newly generated public certificate here")',
  );
  expect(step5.textContent).not.toMatch(/here\.["”]\./);
});

describe("the setup guide panel", () => {
  function renderWithPanel() {
    render(
      <TestProviders>
        <EnableBankingCard
          appId={appId}
          appIdField={<div>app-id-field</div>}
          privateKeyField={<div>private-key-field</div>}
          actions={<button type="button">Save</button>}
        />
        <GuidePanelHost />
      </TestProviders>,
    );
  }

  test("the entry button opens it; while open it moves focus into it; closing comes back", async () => {
    renderWithPanel();
    const user = userEvent.setup();
    const entry = screen.getByRole("button", {
      name: "Set up Enable Banking: step by step",
    });
    await user.click(entry);
    const close = screen.getByRole("button", { name: "Close the guide" });
    expect(
      screen.getByRole("complementary", { name: "Set up Enable Banking" }),
    ).toContainElement(close);
    expect(close).toHaveFocus();

    // Docked beside the card, the button says where the guide is and goes there.
    expect(entry).toHaveAccessibleName("Guide open on the right");
    entry.focus();
    await user.click(entry);
    expect(close).toHaveFocus();

    await user.click(close);
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(entry).toHaveFocus();
    expect(entry).toHaveAccessibleName("Set up Enable Banking: step by step");
  });
});
