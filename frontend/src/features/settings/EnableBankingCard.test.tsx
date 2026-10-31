import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GuidePanelHost } from "@/app/guide";
import { EnableBankingCard } from "./EnableBankingCard";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";
import { useGuide } from "@/app/guide";
import {
  progressActions,
  resetEbGuideProgress,
} from "./ebGuide/useEbGuideProgress";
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

beforeEach(() => resetEbGuideProgress());
afterEach(() => resetEbGuideProgress());

function withCertificate() {
  server.use(
    http.get("/api/v1/settings/enable-banking/certificate", () =>
      HttpResponse.json({
        certificate_pem:
          "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
        fingerprint: "aa:bb:cc:dd",
      }),
    ),
  );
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

test("the application ID field and connected badge are always visible", () => {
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

  test("the entry button opens it, and clicked again it hides it", async () => {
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

    // Docked beside the card, the same button hides it again.
    expect(entry).toHaveAccessibleName("Hide guide");
    expect(entry).toHaveAttribute("aria-expanded", "true");
    await user.click(entry);
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(entry).toHaveFocus();
    expect(entry).toHaveAccessibleName("Set up Enable Banking: step by step");
    expect(entry).toHaveAttribute("aria-expanded", "false");

    // The panel's own close button does the same.
    await user.click(entry);
    await user.click(screen.getByRole("button", { name: "Close the guide" }));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(entry).toHaveFocus();
  });
});

test("the card keeps the intro and the guide's button, and no inline guide", () => {
  renderCard();
  expect(
    screen.getByText(/^Enable Banking connects finpanel to your banks/),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Set up Enable Banking: step by step" }),
  ).toHaveAttribute("data-guide-entry", "enable-banking");
  expect(screen.queryByText(/set up step by step/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
});

describe("the guide's progress line", () => {
  const entry = () =>
    screen.getByRole("button", { name: "Set up Enable Banking: step by step" });

  test("before starting: how long it takes", () => {
    renderCard();
    expect(entry()).toHaveAccessibleDescription(
      "About 20 minutes. Keep this page open beside Enable Banking's site.",
    );
  });

  test("while going: the step to resume at", async () => {
    progressActions.setEnv("production");
    progressActions.setTicked("policies", true);
    progressActions.setTicked("start", true);
    renderCard();
    expect(
      await screen.findByText(
        "Step 4 of 9: Tell Enable Banking that finpanel makes the key",
      ),
    ).toBeInTheDocument();
    expect(entry()).toHaveAccessibleDescription(
      "Step 4 of 9: Tell Enable Banking that finpanel makes the key",
    );
  });

  test("when finished: the date", () => {
    progressActions.finish("2026-10-15");
    renderCard();
    expect(entry()).toHaveAccessibleDescription("Done on 15 October 2026.");
  });
});

describe("the Signing key section", () => {
  test("collapsed, it says whether a key is set, with its fingerprint", async () => {
    withCertificate();
    renderCard();
    const summary = await screen.findByText("Set, fingerprint");
    expect(summary.closest("summary")).toHaveTextContent(
      "Signing keySet, fingerprintaa:bb:cc:dd",
    );
    expect(screen.queryByText("private-key-field")).not.toBeInTheDocument();
  });

  test("it holds the certificate, Regenerate and the private key field", async () => {
    withCertificate();
    renderCard();
    const user = userEvent.setup();
    await user.click(await screen.findByText("Signing key"));
    expect(
      screen.getByRole("button", { name: "Copy public certificate" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Regenerate" }),
    ).toBeInTheDocument();
    expect(screen.getByText("private-key-field")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Use your own private key" }),
    ).toBeInTheDocument();
  });

  test("Regenerate asks first, then makes a new key", async () => {
    withCertificate();
    let generated = 0;
    server.use(
      http.post("/api/v1/settings/enable-banking/keypair", () => {
        generated += 1;
        return HttpResponse.json({
          certificate_pem:
            "-----BEGIN CERTIFICATE-----\nnew\n-----END CERTIFICATE-----",
          fingerprint: "ee:ff",
        });
      }),
    );
    renderCard();
    const user = userEvent.setup();
    await user.click(await screen.findByText("Signing key"));
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(generated).toBe(0);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/invalidates the application/i);
    await user.click(
      within(dialog).getByRole("button", { name: "Regenerate" }),
    );
    await vi.waitFor(() => expect(generated).toBe(1));
  });

  test("without a key, it sends to the guide's certificate step", async () => {
    function GuideState() {
      const { open, stepId } = useGuide();
      return <p>guide: {open ? stepId : "closed"}</p>;
    }
    render(
      <TestProviders>
        <EnableBankingCard
          appId={appId}
          appIdField={<div>app-id-field</div>}
          privateKeyField={<div>private-key-field</div>}
          actions={null}
        />
        <GuideState />
      </TestProviders>,
    );
    const user = userEvent.setup();
    expect(await screen.findByText("Not set yet")).toBeInTheDocument();
    await user.click(screen.getByText("Signing key"));
    expect(
      screen.getByText(
        "finpanel has no signing key yet. Step 6 of the setup guide makes one.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Regenerate" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Open the setup guide at step 6" }),
    );
    expect(screen.getByText("guide: certificate")).toBeInTheDocument();
  });
});

describe("when the signing key can't be read", () => {
  test("it never says there is no key, never sends to step 6, and offers to try again", async () => {
    let fail = true;
    server.use(
      http.get("/api/v1/settings/enable-banking/certificate", () =>
        fail
          ? problem(500, "server_error")
          : HttpResponse.json({
              certificate_pem:
                "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
              fingerprint: "aa:bb:cc:dd",
            }),
      ),
    );
    renderCard();
    const user = userEvent.setup();
    expect(await screen.findByText("Couldn't check")).toBeInTheDocument();
    await user.click(screen.getByText("Signing key"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "finpanel couldn't read its signing key, so it can't tell whether one exists.",
    );
    expect(screen.queryByText("Not set yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/has no signing key/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /open the setup guide/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /generate key pair/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Regenerate" }),
    ).not.toBeInTheDocument();
    // Bringing your own key still works.
    expect(screen.getByText("private-key-field")).toBeInTheDocument();

    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Copy public certificate" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
