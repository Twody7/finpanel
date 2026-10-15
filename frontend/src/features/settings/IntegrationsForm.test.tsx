import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GuidePanelHost, useGuide } from "@/app/guide";
import { IntegrationsForm } from "./IntegrationsForm";
import { TestProviders } from "@/test/providers";
import { ApiError } from "@/shared/api/errors";
import { server, http, HttpResponse } from "@/test/server";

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
  // The private key row now lives inside the guide's advanced, "bring your own key"
  // section rather than on the card face - open both disclosures to reach it.
  await user.click(screen.getByText(/set up step by step/i));
  await user.click(
    screen.getByText(/bring your own private key/i, { selector: "summary" }),
  );
  expect(screen.getByText(/configured/i)).toBeInTheDocument();
  expect(screen.getByText(/•••• ----/)).toBeInTheDocument();
  await user.type(screen.getByLabelText(/application id/i), "app-123");
  await user.click(screen.getByRole("button", { name: /^save$/i }));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledWith("enable_banking.app_id", "app-123");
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
  await user.type(screen.getByLabelText(/application id/i), "app-123");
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
  await user.click(screen.getByText(/set up step by step/i));
  await user.click(
    screen.getByText(/bring your own private key/i, { selector: "summary" }),
  );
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
  expect(await screen.findByText(/^connected$/i)).toBeInTheDocument();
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

describe("a failed Enable Banking test opens the setup guide where the fix is", () => {
  function GuideStep() {
    const { open, stepId } = useGuide();
    return <p>guide: {open ? stepId : "closed"}</p>;
  }

  async function probeWith(result: Record<string, unknown>) {
    server.use(
      http.get("/api/v1/settings/probes", () =>
        HttpResponse.json({ groups: ["enable_banking"] }),
      ),
    );
    render(
      <TestProviders>
        <IntegrationsForm
          items={items}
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
    ["auth_rejected", "certificate"],
    ["missing_key", "certificate"],
    ["refused", "troubleshoot"],
  ])("%s opens it at %s", async (reason, step) => {
    const user = await probeWith({ status: "failed", detail: "No.", reason });
    await user.click(
      await screen.findByRole("button", { name: "Open the setup guide" }),
    );
    expect(screen.getByText(`guide: ${step}`)).toBeInTheDocument();
    expect(
      screen.getByRole("complementary", { name: "Set up Enable Banking" }),
    ).toBeInTheDocument();
  });

  test.each(["unreachable", "rate_limited", "missing_app_id"])(
    "%s has nothing in the guide to point at",
    async (reason) => {
      await probeWith({ status: "failed", detail: "No.", reason });
      await screen.findByText(/failed/i);
      expect(
        screen.queryByRole("button", { name: "Open the setup guide" }),
      ).not.toBeInTheDocument();
    },
  );
});
