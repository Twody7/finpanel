import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GuidePanelHost, useGuide } from "@/app/guide";
import { IntegrationsForm } from "./IntegrationsForm";
import { TestProviders } from "@/test/providers";
import { ApiError } from "@/shared/api/errors";
import { server, http, HttpResponse } from "@/test/server";
import {
  STORAGE_KEY,
  progressActions,
  resetEbGuideProgress,
} from "./ebGuide/useEbGuideProgress";

const APP_ID = "0f8e2c1a-5b7d-4e3f-9a6b-2c4d8e1f0a3b";

beforeEach(() => resetEbGuideProgress());
afterEach(() => resetEbGuideProgress());

const items = [
  {
    key: "enable_banking.app_id",
    type: "string",
    is_secret: false,
    group: "enable_banking",
    label_key: "settings.eb.app_id",
    is_set: false,
    hint: null,
    value: null,
  },
  {
    key: "enable_banking.private_key",
    type: "pem",
    is_secret: true,
    group: "enable_banking",
    label_key: "settings.eb.private_key",
    is_set: true,
    hint: "----",
    value: null,
  },
];

test("secret shows badge and hint, saving sends only the changed key", async () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={onSave}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  // The private key row lives in the card's "Signing key" section.
  await user.click(screen.getByText("Signing key"));
  expect(screen.getByText(/configured/i)).toBeInTheDocument();
  expect(screen.getByText(/•••• ----/)).toBeInTheDocument();
  await user.type(screen.getByLabelText(/application id/i), APP_ID);
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledWith("enable_banking.app_id", APP_ID);
});

test("shows the save error detail when onSave rejects", async () => {
  const onSave = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError(400, "bad-request", "Bad request", "must be a PEM block"),
    );
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={onSave}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/application id/i), APP_ID);
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /must be a pem block/i,
  );
});

test("clearing a secret is confirmed first and reports a failure", async () => {
  const onClear = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError(500, "server-error", "Server error", "Storage unavailable"),
    );
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={onClear}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByText("Signing key"));
  await user.click(screen.getByRole("button", { name: /^clear$/i }));
  expect(onClear).not.toHaveBeenCalled();
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /^clear$/i,
    }),
  );
  // A failed delete used to show nothing at all while the field still read "Configured".
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /storage unavailable/i,
  );
});

test("Test connection is hidden for a group with no registered probe", () => {
  server.use(
    http.get("/api/v1/settings/probes", () =>
      HttpResponse.json({ groups: [] }),
    ),
  );
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  expect(
    screen.queryByRole("button", { name: /test connection/i }),
  ).not.toBeInTheDocument();
});

const retentionItems = [
  {
    key: "security.session_idle_minutes",
    type: "integer",
    is_secret: false,
    group: "security",
    label_key: "settings.security.idle",
    is_set: true,
    hint: null,
    value: 30,
  },
  {
    key: "security.session_max_hours",
    type: "integer",
    is_secret: false,
    group: "security",
    label_key: "settings.security.max",
    is_set: true,
    hint: null,
    value: 24,
  },
];

// jsdom computes no geometry, so "these three integers sit on one row" is not observable
// here. `fieldLayout` is a new prop with no visual difference for any *other* consumer
// (it defaults to "stack" so they keep the class string they always had) - these tests
// assert the structural difference between the two layouts instead: which container class
// wraps the fields.
test('fieldLayout="inline" (default omitted) wraps fields in the stacked flex-col container', () => {
  render(
    <TestProviders>
      <IntegrationsForm
        items={retentionItems}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const idleInput = screen.getByLabelText(/idle/i);
  const container = idleInput.closest(".max-w-2xl, .flex-wrap");
  expect(container).not.toBeNull();
  expect(container!.className).toContain("flex-col");
  expect(container!.className).not.toContain("flex-wrap");
});

// A flex-wrap row sized each item by its *label*, not its w-32 input, so three retention
// integers never fit one row at any width - the third always stranded onto its own line.
// A deliberate 2-column grid with items-end shares a baseline across the boxes despite
// labels wrapping to different heights.
test('fieldLayout="inline" puts the short fields on one line, three across, instead of the stacked column', () => {
  render(
    <TestProviders>
      <IntegrationsForm
        items={retentionItems}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
        fieldLayout="inline"
      />
    </TestProviders>,
  );
  const idleInput = screen.getByLabelText(/idle/i);
  const container = idleInput.closest(".max-w-2xl, .items-end");
  expect(container).not.toBeNull();
  expect(container!.className).toContain("sm:grid-cols-3");
  expect(container!.className).toContain("items-end");
  expect(container!.className).not.toContain("max-w-2xl");
  // Both retention fields still share the same grid container.
  const maxHoursInput = screen.getByLabelText(/maximum session duration/i);
  expect(maxHoursInput.closest(".items-end")).toBe(container);
});

test("Test connection shows and reports the result once a probe is registered for the group", async () => {
  server.use(
    http.get("/api/v1/settings/probes", () =>
      HttpResponse.json({ groups: ["enable_banking"] }),
    ),
  );
  const onProbe = vi.fn().mockResolvedValue({ status: "ok", detail: "" });
  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={onProbe}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: /test connection/i }),
  );
  expect(
    await screen.findByText(
      "Connected. Enable Banking accepted this Application ID and key.",
    ),
  ).toBeInTheDocument();
});

// The setup wizard already puts its step in a card; there the groups follow one another as
// plain sections, so no card lands inside that card. Only the admin tab's grid draws cards.
test('cardLayout "stack" (the default) draws no card chrome; "grid" does', () => {
  const { unmount } = render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
      />
    </TestProviders>,
  );
  const stacked = screen.getByRole("region", { name: /enable banking/i });
  expect(stacked).not.toHaveClass("rounded-lg");
  unmount();

  render(
    <TestProviders>
      <IntegrationsForm
        items={items}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
        cardLayout="grid"
      />
    </TestProviders>,
  );
  expect(screen.getByRole("region", { name: /enable banking/i })).toHaveClass(
    "rounded-lg",
    "border",
    "bg-surface",
  );
});

describe("an Enable Banking test reads from its reason, and opens the guide where the fix is", () => {
  function GuideStep() {
    const { open, stepId } = useGuide();
    return <p>guide: {open ? stepId : "closed"}</p>;
  }

  async function probeWith(
    result: Record<string, unknown>,
    appIdValue: string | null = null,
  ) {
    server.use(
      http.get("/api/v1/settings/probes", () =>
        HttpResponse.json({ groups: ["enable_banking"] }),
      ),
    );
    const withAppId = items.map((i) =>
      i.key === "enable_banking.app_id" && appIdValue
        ? { ...i, is_set: true, value: appIdValue }
        : i,
    );
    render(
      <TestProviders>
        <IntegrationsForm
          items={withAppId}
          onSave={vi.fn()}
          onClear={vi.fn().mockResolvedValue(undefined)}
          onProbe={vi.fn().mockResolvedValue(result)}
        />
        <GuideStep />
        <GuidePanelHost />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: /test connection/i }),
    );
    return user;
  }

  test.each([
    [
      { reason: "missing_app_id" },
      "The Application ID is empty. Paste it from your application's card in Enable Banking, then click Save.",
    ],
    [
      { reason: "missing_key" },
      "finpanel has no signing key yet. Generate one in step 6 of the setup guide, then test again.",
    ],
    [
      { reason: "missing_both" },
      "finpanel has no signing key and no Application ID yet. Start at step 6 of the setup guide: it makes the key, and the steps after it get the Application ID.",
    ],
    [
      { reason: "auth_rejected" },
      "Enable Banking didn't accept this Application ID with this key. Check that the ID comes from the application you registered with this finpanel's certificate, then test again.",
    ],
    [
      { reason: "unreachable" },
      "finpanel couldn't reach Enable Banking. Check that the computer finpanel runs on is online, then test again in a minute.",
    ],
    [
      { reason: "rate_limited", retry_after: 30 },
      "Enable Banking asked finpanel to slow down. Test again in 30 seconds.",
    ],
    [
      { reason: "rate_limited", retry_after: 89 },
      "Enable Banking asked finpanel to slow down. Test again in 89 seconds.",
    ],
    [
      { reason: "rate_limited", retry_after: 90 },
      "Enable Banking asked finpanel to slow down. Test again in about 2 minutes.",
    ],
    [
      { reason: "rate_limited", retry_after: 300 },
      "Enable Banking asked finpanel to slow down. Test again in about 5 minutes.",
    ],
    [
      { reason: "rate_limited", retry_after: 3600 },
      "Enable Banking asked finpanel to slow down. Test again in about 60 minutes.",
    ],
    [
      { reason: "rate_limited", retry_after: null },
      "Enable Banking asked finpanel to slow down. Test again in a minute.",
    ],
    [
      { reason: "refused", code: "ACCESS_DENIED" },
      'Enable Banking refused the test (ACCESS_DENIED). See "If something goes wrong" in the setup guide.',
    ],
    [
      { reason: "refused", code: null },
      'Enable Banking refused the test. See "If something goes wrong" in the setup guide.',
    ],
  ])("%o says its own sentence", async (fields, sentence) => {
    await probeWith({ status: "failed", detail: "Provider prose.", ...fields });
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText(/provider prose/i)).not.toBeInTheDocument();
  });

  test("a failure without a reason falls back to the server's detail", async () => {
    await probeWith({ status: "failed", detail: "Something else." });
    expect(
      await screen.findByText("Failed: Something else."),
    ).toBeInTheDocument();
  });

  test.each([
    ["auth_rejected", "certificate", "Open the setup guide at step 6"],
    ["missing_key", "certificate", "Open the setup guide at step 6"],
    ["missing_both", "certificate", "Open the setup guide at step 6"],
    ["refused", "troubleshoot", "Open the setup guide"],
  ])("%s opens it at %s", async (reason, step, label) => {
    const user = await probeWith({ status: "failed", detail: "No.", reason });
    await user.click(await screen.findByRole("button", { name: label }));
    expect(screen.getByText(`guide: ${step}`)).toBeInTheDocument();
    expect(
      screen.getByRole("complementary", { name: "Set up Enable Banking" }),
    ).toBeInTheDocument();
  });

  test("step numbers follow the environment being followed", async () => {
    progressActions.setEnv("sandbox");
    await probeWith({ status: "failed", detail: "No.", reason: "missing_key" });
    expect(
      await screen.findByText(
        "finpanel has no signing key yet. Generate one in step 5 of the setup guide, then test again.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open the setup guide at step 5" }),
    ).toBeInTheDocument();
  });

  test.each(["unreachable", "rate_limited", "missing_app_id"])(
    "%s has nothing in the guide to point at",
    async (reason) => {
      await probeWith({ status: "failed", detail: "No.", reason });
      await screen.findByText(
        /^(The Application ID is empty|finpanel couldn't reach|Enable Banking asked)/,
      );
      expect(
        screen.queryByRole("button", { name: /open the setup guide/i }),
      ).not.toBeInTheDocument();
    },
  );

  test("a passing test of the saved ID ticks the guide's step; a failing or throwing one un-ticks it", async () => {
    server.use(
      http.get("/api/v1/settings/probes", () =>
        HttpResponse.json({ groups: ["enable_banking"] }),
      ),
    );
    const onProbe = vi
      .fn()
      .mockResolvedValueOnce({ status: "ok", detail: "" })
      .mockResolvedValueOnce({
        status: "failed",
        detail: "No.",
        reason: "auth_rejected",
      })
      .mockResolvedValueOnce({ status: "ok", detail: "" })
      .mockRejectedValueOnce(new Error("network down"));
    render(
      <TestProviders>
        <IntegrationsForm
          items={items.map((i) =>
            i.key === "enable_banking.app_id"
              ? { ...i, is_set: true, value: APP_ID }
              : i,
          )}
          onSave={vi.fn()}
          onClear={vi.fn().mockResolvedValue(undefined)}
          onProbe={onProbe}
        />
      </TestProviders>,
    );
    const user = userEvent.setup();
    const test = await screen.findByRole("button", {
      name: /test connection/i,
    });
    const tickedFor = () =>
      JSON.parse(localStorage.getItem(STORAGE_KEY)!).probeOkFor as
        string | null;

    await user.click(test);
    await screen.findByText(/^Connected\./);
    expect(tickedFor()).toBe(APP_ID);

    await user.click(test);
    await screen.findByText(/didn't accept this Application ID/);
    expect(tickedFor()).toBeNull();

    await user.click(test);
    await screen.findByText(/^Connected\./);
    expect(tickedFor()).toBe(APP_ID);

    await user.click(test);
    await screen.findByText(/^Failed: /);
    expect(tickedFor()).toBeNull();
  });
});

describe("the Application ID field", () => {
  function renderForm(onSave = vi.fn().mockResolvedValue(undefined)) {
    render(
      <TestProviders>
        <IntegrationsForm
          items={items}
          onSave={onSave}
          onClear={vi.fn().mockResolvedValue(undefined)}
          onProbe={vi.fn()}
        />
      </TestProviders>,
    );
    return { user: userEvent.setup(), onSave };
  }

  test("saves the ID without the spaces and the brackets copied with it", async () => {
    const { user, onSave } = renderForm();
    await user.type(screen.getByLabelText("Application ID"), ` (${APP_ID}) `);
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    expect(onSave).toHaveBeenCalledWith("enable_banking.app_id", APP_ID);
  });

  test("says it isn't an Application ID on blur, never while typing, and won't save it", async () => {
    const { user, onSave } = renderForm();
    const field = screen.getByLabelText("Application ID");
    await user.type(field, "finpanel");
    expect(
      screen.queryByText(/that isn't an application id/i),
    ).not.toBeInTheDocument();
    await user.tab();
    expect(
      await screen.findByText(
        /^That isn't an Application ID\. Copy the code in brackets/,
      ),
    ).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    // Typing again clears it until the next blur.
    await user.type(field, "x");
    expect(
      screen.queryByText(/that isn't an application id/i),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(
      screen.getByText(/that isn't an application id/i),
    ).toBeInTheDocument();
  });

  test("has the id the guide sends focus to", () => {
    renderForm();
    expect(screen.getByLabelText("Application ID")).toHaveAttribute(
      "id",
      "setting-enable_banking.app_id",
    );
  });
});

describe("Google Drive", () => {
  const item = (key: string, is_secret: boolean, is_set = true) => ({
    key,
    type: "string",
    is_secret,
    group: "gdrive",
    label_key: `settings.${key}`,
    is_set,
    hint: null,
    value: is_secret || !is_set ? null : "123-x.apps.googleusercontent.com",
    choices: null,
  });

  test("the card heading carries the Google Drive icon, hidden from assistive tech", () => {
    render(
      <TestProviders>
        <IntegrationsForm
          items={[
            item("gdrive.client_id", false),
            item("gdrive.client_secret", true),
          ]}
          groups={["gdrive"]}
          onSave={() => undefined}
          onClear={async () => undefined}
          onProbe={async () => ({ status: "ok", detail: "x" })}
        />
      </TestProviders>,
    );
    const icon = screen.getByTestId("provider-icon-gdrive");
    expect(icon).toHaveAttribute("alt", "");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon.closest("h2, h3")).toHaveTextContent("Google Drive");
  });

  test("Google Drive's test result reads in Drive's words, not Enable Banking's", async () => {
    server.use(
      http.get("/api/v1/settings/probes", () =>
        HttpResponse.json({ groups: ["gdrive"] }),
      ),
    );
    render(
      <TestProviders>
        <IntegrationsForm
          items={[
            item("gdrive.client_id", false),
            item("gdrive.client_secret", true),
          ]}
          groups={["gdrive"]}
          onSave={() => undefined}
          onClear={async () => undefined}
          onProbe={async () => ({
            status: "failed",
            detail: "x",
            reason: "revoked",
          })}
        />
      </TestProviders>,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Test connection" }),
    );
    expect(
      await screen.findByText(
        "Google Drive stopped accepting finpanel. Choose Reconnect below.",
      ),
    ).toBeInTheDocument();
  });

  test("a Disconnect takes away the Test connection sentence it made stale", async () => {
    let connected = true;
    server.use(
      http.get("/api/v1/settings/probes", () =>
        HttpResponse.json({ groups: ["gdrive"] }),
      ),
      http.get("/api/v1/integrations/google-drive/status", () =>
        HttpResponse.json({
          configured: true,
          connected,
          email: connected ? "person@example.com" : null,
          folder_name: connected ? "finpanel backups" : null,
          folder_url: connected
            ? "https://drive.google.com/drive/folders/f1"
            : null,
          connected_at: null,
        }),
      ),
      http.delete("/api/v1/integrations/google-drive", () => {
        connected = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    render(
      <TestProviders>
        <IntegrationsForm
          items={[
            item("gdrive.client_id", false),
            item("gdrive.client_secret", true),
          ]}
          groups={["gdrive"]}
          onSave={() => undefined}
          onClear={async () => undefined}
          onProbe={async () => ({ status: "ok", detail: "" })}
        />
      </TestProviders>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Test connection" }),
    );
    const ok =
      "Connected. Google accepted finpanel, and the backup folder is there.";
    expect(await screen.findByText(ok)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(
      screen.getByRole("button", { name: "Disconnect Google Drive" }),
    );
    await screen.findByRole("button", { name: "Connect Google Drive" });
    expect(screen.queryByText(ok)).toBeNull();
  });

  test("the card sits under its heading; Connect waits for Save, and a Save reads the connection again", async () => {
    let reads = 0;
    let configured = false;
    server.use(
      http.get("/api/v1/integrations/google-drive/status", () => {
        reads += 1;
        return HttpResponse.json({
          configured,
          connected: false,
          email: null,
          folder_name: null,
          folder_url: null,
          connected_at: null,
        });
      }),
    );
    const onSave = vi.fn(async () => {
      configured = true;
    });
    render(
      <TestProviders>
        <IntegrationsForm
          items={[
            item("gdrive.client_id", false, false),
            item("gdrive.client_secret", true, false),
          ]}
          groups={["gdrive"]}
          onSave={onSave}
          onClear={async () => undefined}
          onProbe={vi.fn()}
        />
      </TestProviders>,
    );
    const user = userEvent.setup();
    expect(
      screen.getByRole("heading", { name: "Google Drive" }),
    ).toBeInTheDocument();
    const connect = await screen.findByRole("button", {
      name: "Connect Google Drive",
    });
    expect(connect).toHaveAccessibleDescription(
      "Add your client ID and secret above and save them, then connect.",
    );
    await user.type(
      screen.getByLabelText("Client ID"),
      "123-x.apps.googleusercontent.com",
    );
    expect(connect).toHaveAccessibleDescription(
      "Save first: connecting uses the saved client ID and secret.",
    );
    const before = reads;
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    expect(onSave).toHaveBeenCalled();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() => expect(connect).toBeEnabled());
  });
});

test('fieldLayout="grid" puts a switch after the keys, across both columns', () => {
  const pricing = [
    {
      key: "investments.fetch_logos",
      type: "boolean",
      is_secret: false,
      group: "pricing",
      label_key: "settings.pricing.fetch_logos",
      is_set: false,
      hint: null,
      value: true,
    },
    {
      key: "pricing.coingecko.api_key",
      type: "string",
      is_secret: true,
      group: "pricing",
      label_key: "settings.pricing.coingecko",
      is_set: false,
      hint: null,
      value: null,
    },
    {
      key: "pricing.alpha_vantage.api_key",
      type: "string",
      is_secret: true,
      group: "pricing",
      label_key: "settings.pricing.alpha_vantage",
      is_set: false,
      hint: null,
      value: null,
    },
  ];
  render(
    <TestProviders>
      <IntegrationsForm
        items={pricing}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
        fieldLayout="grid"
      />
    </TestProviders>,
  );
  const control = screen.getByRole("switch", {
    name: "Fetch logos for your holdings",
  });
  const cell = control.closest(
    '[class*="[@container(min-width:48rem)]:col-span-2"]',
  )!;
  expect(cell).not.toBe(null);
  // Last in the grid, after both provider keys.
  expect(cell.parentElement!.lastElementChild).toBe(cell);
  expect(control).toHaveAccessibleDescription(
    "finpanel downloads each listing's logo once, by its ticker, and keeps it.",
  );
});

test("a host card shown before its group arrives keeps what was typed in it when the group comes", async () => {
  const noop = () => Promise.resolve({ status: "ok" as const });
  const form = (list: typeof items) => (
    <TestProviders>
      <IntegrationsForm
        items={list as never}
        groups={["enable_banking", "search"]}
        cardLayout="grid"
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={noop as never}
        insertAfter={{ enable_banking: <input aria-label="Host field" /> }}
      />
    </TestProviders>
  );
  const { rerender } = render(form([]));
  const field = screen.getByLabelText("Host field");
  await userEvent.setup().type(field, "kept");
  rerender(form(items));
  await screen.findByRole("region", { name: /enable banking/i });
  // The same element, moved after its group's card: never remounted, so nothing is lost.
  expect(screen.getByLabelText("Host field")).toBe(field);
  expect(field).toHaveValue("kept");
  const region = screen.getByRole("region", { name: /enable banking/i });
  expect(
    region.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("each price provider has its own guide's button, which opens that guide beside the page", async () => {
  const pricing = ["alpha_vantage", "coingecko"].map((provider) => ({
    key: `pricing.${provider}.api_key`,
    type: "string",
    is_secret: true,
    group: "pricing",
    label_key: `settings.pricing.${provider}`,
    is_set: false,
    hint: null,
    value: null,
  }));
  render(
    <TestProviders>
      <IntegrationsForm
        items={pricing}
        onSave={vi.fn()}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onProbe={vi.fn()}
        fieldLayout="grid"
      />
      <GuidePanelHost />
    </TestProviders>,
  );
  const user = userEvent.setup();
  // Nothing unfolds inside the card any more.
  expect(document.querySelector("details")).toBeNull();
  for (const [button, title, field] of [
    [
      "Set up Alpha Vantage: step by step",
      "Set up Alpha Vantage",
      "Alpha Vantage API key (optional)",
    ],
    [
      "Set up CoinGecko: step by step",
      "Set up CoinGecko",
      "CoinGecko API key (optional)",
    ],
  ] as const) {
    const entry = screen.getByRole("button", { name: button });
    expect(entry).toHaveAttribute("data-guide-entry");
    await user.click(entry);
    const panel = screen.getByRole("complementary", { name: title });
    expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
    await user.click(
      within(panel).getByRole("button", { name: "Go to the key field" }),
    );
    expect(screen.queryByRole("complementary")).toBeNull();
    await waitFor(() => expect(screen.getByLabelText(field)).toHaveFocus());
  }
});
