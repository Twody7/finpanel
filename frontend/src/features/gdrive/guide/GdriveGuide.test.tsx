import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GuidePanelHost, guideAllowedOn } from "@/app/guide";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { GoogleDriveCard } from "../GoogleDriveCard";

const realMatchMedia = window.matchMedia;

/** Docked from 1024px, a sheet below. */
function viewport(wide: boolean) {
  window.matchMedia = (query: string) =>
    ({
      matches: /min-width: ?1024px/.test(query) ? wide : true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

afterEach(() => {
  window.matchMedia = realMatchMedia;
  sessionStorage.clear();
});

function serveStatus(over: Record<string, unknown> = {}) {
  server.use(
    http.get("/api/v1/integrations/google-drive/status", () =>
      HttpResponse.json({
        configured: false,
        connected: false,
        email: null,
        folder_name: null,
        folder_url: null,
        connected_at: null,
        ...over,
      }),
    ),
  );
}

/** The card (with a stand-in Client ID field) and the panel host, as Integrations has them. */
function renderCard() {
  render(
    <TestProviders>
      <GoogleDriveCard
        clientIdField={
          <input id="setting-gdrive.client_id" aria-label="Client ID" />
        }
        clientSecretField={null}
        actions={null}
        credentialsDirty={false}
      />
      {/* The shells (Layout, the wizard) host the panel; here the test does. */}
      <GuidePanelHost />
    </TestProviders>,
  );
  return userEvent.setup();
}

const OPEN = "Set up Google Drive: step by step";
const heading = (name: string) =>
  screen.findByRole("heading", { level: 3, name });

/** A row of the step list, as a screen reader names it ("7. Paste the ID..."). */
const row = (n: number, title: string) =>
  screen.getByRole("button", { name: new RegExp(`^${n}\\.\\s*${title}$`) });

/** Opens the guide from the card: docked beside the page, or a sheet over it on a phone. */
async function openGuide(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: OPEN }));
  return screen.findByRole(
    window.matchMedia("(min-width: 1024px)").matches
      ? "complementary"
      : "dialog",
    { name: "Set up Google Drive" },
  );
}

test("the card opens the guide beside it, which walks the eight steps", async () => {
  serveStatus();
  const user = renderCard();
  const entry = await screen.findByRole("button", { name: OPEN });
  expect(entry).toHaveAttribute("data-guide-entry", "google-drive");
  const panel = await openGuide(user);
  expect(panel).toBeInTheDocument();
  expect(
    await heading("Step 1 of 8: Create a Google Cloud project"),
  ).toBeInTheDocument();
  // Docked: the whole list, numbered, with no ticks; the card's button now hides the guide.
  const rows = within(
    screen.getByRole("list", { name: "Setup steps" }),
  ).getAllByRole("button");
  expect(rows).toHaveLength(8);
  expect(rows[0]).toHaveAttribute("aria-current", "step");
  expect(screen.getByRole("button", { name: "Hide guide" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(screen.queryByText(/Easier on a computer/)).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Next step" }));
  expect(
    await heading("Step 2 of 8: Turn on the Google Drive API"),
  ).toBeInTheDocument();
  // The step's screenshot, at its real size, with no placeholder left.
  const shot = screen.getByRole("img", {
    name: "The Google Drive API page with Enable outlined.",
  });
  expect(shot).toHaveAttribute(
    "src",
    "/guide/google-drive/gd-02-enable-drive-api.webp",
  );
  expect(shot).toHaveAttribute("width", "760");
  expect(shot).toHaveAttribute("height", "340");
  expect(screen.queryByText(/Screenshot coming soon/)).not.toBeInTheDocument();
  // The change of step is announced; Google's labels are set apart.
  await waitFor(() =>
    expect(
      screen.getByText("Step 2 of 8: Turn on the Google Drive API", {
        selector: "[aria-live]",
      }),
    ).toBeInTheDocument(),
  );
  expect(screen.getByText('"Enable"', { selector: "li span" })).toHaveClass(
    "font-medium",
  );
});

test("Back to step 1 leaves focus on Next step, and step 1 has no Back", async () => {
  serveStatus();
  const user = renderCard();
  await openGuide(user);
  await heading("Step 1 of 8: Create a Google Cloud project");
  expect(
    screen.queryByRole("button", { name: "Back" }),
  ).not.toBeInTheDocument();
  const next = screen.getByRole("button", { name: "Next step" });
  await user.click(next);
  await heading("Step 2 of 8: Turn on the Google Drive API");
  // Pressed again and again, Next step keeps the focus.
  expect(next).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Back" }));
  await heading("Step 1 of 8: Create a Google Cloud project");
  expect(
    screen.queryByRole("button", { name: "Back" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next step" })).toHaveFocus();
});

test("the last step's Done closes the guide and puts focus back on the card's button", async () => {
  serveStatus();
  const user = renderCard();
  await openGuide(user);
  await heading("Step 1 of 8: Create a Google Cloud project");
  await user.click(row(7, "Paste the ID and secret into finpanel"));
  await heading("Step 7 of 8: Paste the ID and secret into finpanel");
  const primary = screen.getByRole("button", { name: "Next step" });
  primary.focus();
  await user.click(primary);
  await heading("Step 8 of 8: Connect Google Drive");
  // The same button, relabelled: focus never drops.
  const done = screen.getByRole("button", { name: "Done" });
  expect(done).toBe(primary);
  expect(done).toHaveFocus();
  expect(
    screen.getByText(/From now on, every backup also goes to that folder/),
  ).toBeInTheDocument();
  await user.click(done);
  await waitFor(() =>
    expect(
      screen.queryByRole("complementary", { name: "Set up Google Drive" }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("button", { name: OPEN })).toHaveFocus();
});

test("reopened from the card, the guide is at the step it was closed on", async () => {
  serveStatus();
  const user = renderCard();
  await openGuide(user);
  await heading("Step 1 of 8: Create a Google Cloud project");
  await user.click(row(5, "Publish the app"));
  await heading("Step 5 of 8: Publish the app");
  await user.click(screen.getByRole("button", { name: "Close the guide" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("complementary", { name: "Set up Google Drive" }),
    ).not.toBeInTheDocument(),
  );
  await openGuide(user);
  expect(await heading("Step 5 of 8: Publish the app")).toBeInTheDocument();
});

test("with the ID and secret saved but Drive not connected, it opens at Connect Google Drive", async () => {
  serveStatus({ configured: true, connected: false });
  const user = renderCard();
  // The card has read the status by the time it offers to connect.
  await screen.findByRole("button", { name: "Connect Google Drive" });
  await openGuide(user);
  expect(
    await heading("Step 8 of 8: Connect Google Drive"),
  ).toBeInTheDocument();
});

test("Go to the Client ID field focuses the card's field beside the docked guide", async () => {
  serveStatus();
  const user = renderCard();
  await openGuide(user);
  await user.click(row(7, "Paste the ID and secret into finpanel"));
  await user.click(
    await screen.findByRole("button", { name: "Go to the Client ID field" }),
  );
  expect(screen.getByRole("textbox", { name: "Client ID" })).toHaveFocus();
  // Docked, the guide stays open beside the field.
  expect(
    screen.getByRole("complementary", { name: "Set up Google Drive" }),
  ).toBeInTheDocument();
});

test("each Google step links to its page in a new tab, and says so", async () => {
  serveStatus();
  const user = renderCard();
  await openGuide(user);
  const link = await screen.findByRole("link", {
    name: "Open Google Cloud (opens in a new tab)",
  });
  expect(link).toHaveAttribute("href", "https://console.cloud.google.com/");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await user.click(row(4, "Let finpanel see only its own files"));
  expect(
    await screen.findByRole("link", {
      name: "Open the Data Access page (opens in a new tab)",
    }),
  ).toHaveAttribute("href", "https://console.cloud.google.com/auth/scopes");
});

test("the troubleshooting and the colophon sit under the step", async () => {
  serveStatus();
  const user = renderCard();
  await openGuide(user);
  await heading("Step 1 of 8: Create a Google Cloud project");
  await user.click(screen.getByText("If something goes wrong"));
  expect(
    screen.getByRole("heading", {
      name: "Backups stopped reaching Google Drive after about a week",
    }),
  ).toBeInTheDocument();
  // The likeliest setup slip: connecting works without the API, uploading doesn't.
  expect(
    screen.getByRole("heading", {
      name: "finpanel says the Google Drive API is off",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: /Read this guide on GitHub/ }),
  ).toHaveAttribute(
    "href",
    "https://github.com/Twody7/finpanel/blob/main/docs/guides/google-drive.md",
  );
  expect(
    // The month the labels were checked (LABELS_CHECKED_ON), whatever it is.
    screen.getByText(/^Checked against Google's pages in \p{L}+ \d{4}\./u),
  ).toBeInTheDocument();
});

describe("on a phone", () => {
  test("the list folds, a pick keeps focus on the fold, and the phone tip shows", async () => {
    viewport(false);
    serveStatus();
    const user = renderCard();
    await openGuide(user);
    await heading("Step 1 of 8: Create a Google Cloud project");
    expect(screen.getByText(/Easier on a computer/)).toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "Setup steps" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Step 1 of 8 · Show all steps" }),
    );
    await user.click(row(3, "Register finpanel with Google"));
    await heading("Step 3 of 8: Register finpanel with Google");
    expect(
      screen.getByRole("button", { name: "Step 3 of 8 · Show all steps" }),
    ).toHaveFocus();
  });

  test("Go to the Client ID field closes the sheet over the card and focuses the field", async () => {
    viewport(false);
    serveStatus();
    const user = renderCard();
    await openGuide(user);
    await user.click(
      await screen.findByRole("button", {
        name: "Step 1 of 8 · Show all steps",
      }),
    );
    await user.click(row(7, "Paste the ID and secret into finpanel"));
    await user.click(
      await screen.findByRole("button", { name: "Go to the Client ID field" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Client ID" })).toHaveFocus(),
    );
    expect(
      screen.queryByRole("dialog", { name: "Set up Google Drive" }),
    ).not.toBeInTheDocument();
    // Pasted and saved, the person reopens the guide for the secret's line: same step.
    await openGuide(user);
    expect(
      await heading("Step 7 of 8: Paste the ID and secret into finpanel"),
    ).toBeInTheDocument();
  });
});

test("the guide belongs to Integrations only: the setup wizard has no Google Drive card", () => {
  expect(guideAllowedOn("google-drive", "/admin/integrations")).toBe(true);
  expect(guideAllowedOn("google-drive", "/admin/integrations/")).toBe(true);
  expect(guideAllowedOn("google-drive", "/setup")).toBe(false);
  expect(guideAllowedOn("google-drive", "/admin/backups")).toBe(false);
});
