import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { backupStatus } from "@/features/backup/fixtures";
import { GoogleDriveCard } from "./GoogleDriveCard";

const status = (over: Record<string, unknown> = {}) => ({
  configured: true,
  connected: false,
  email: null,
  folder_name: null,
  folder_url: null,
  connected_at: null,
  ...over,
});

const CONNECTED = status({
  connected: true,
  email: "person@example.com",
  folder_name: "finpanel backups",
  folder_url: "https://drive.google.com/drive/folders/f1",
  connected_at: "2026-10-01T09:30:00Z",
});

type Status = Record<string, unknown>;

function serveStatus(s: Status | (() => Status)) {
  server.use(
    http.get("/api/v1/integrations/google-drive/status", () =>
      HttpResponse.json(typeof s === "function" ? s() : s),
    ),
  );
}

function show(
  s: Status | (() => Status),
  {
    credentialsDirty = false,
    onConnectionChange,
  }: { credentialsDirty?: boolean; onConnectionChange?: () => void } = {},
) {
  serveStatus(s);
  render(
    <TestProviders>
      <GoogleDriveCard
        clientIdField={<p>client id field</p>}
        clientSecretField={<p>client secret field</p>}
        actions={<p>save row</p>}
        credentialsDirty={credentialsDirty}
        onConnectionChange={onConnectionChange}
      />
    </TestProviders>,
  );
  // Some tests run on fake timers (the dialog's polls); the rest on real ones.
  return userEvent.setup({
    advanceTimers: (ms) => {
      if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
    },
  });
}

const CODE = {
  user_code: "ABCD-EFGH",
  verification_url: "https://www.google.com/device",
  expires_in: 1800,
  interval: 1,
};

/** Connect answers with CODE; each poll answers through `poll` (connected flips the status). */
function serveConnect(poll: () => Promise<unknown> | unknown) {
  server.use(
    http.post("/api/v1/integrations/google-drive/connect", () =>
      HttpResponse.json(CODE),
    ),
    http.post("/api/v1/integrations/google-drive/connect/poll", async () =>
      HttpResponse.json((await poll()) as Status),
    ),
  );
}

afterEach(() => vi.useRealTimers());

const connection = () => screen.getByRole("region", { name: /^connection/i });

test("while loading, the connection section is busy and keeps its shape", async () => {
  show(status());
  expect(connection()).toHaveAttribute("aria-busy", "true");
  expect(
    screen.queryByRole("button", { name: "Connect Google Drive" }),
  ).toBeNull();
  await screen.findByRole("button", { name: "Connect Google Drive" });
  expect(connection()).not.toHaveAttribute("aria-busy");
});

test("a status that can't be read says so, and the credentials stay", async () => {
  server.use(
    http.get("/api/v1/integrations/google-drive/status", () =>
      HttpResponse.json({}, { status: 500 }),
    ),
  );
  render(
    <TestProviders>
      <GoogleDriveCard
        clientIdField={<p>client id field</p>}
        clientSecretField={<p>client secret field</p>}
        actions={<p>save row</p>}
        credentialsDirty={false}
      />
    </TestProviders>,
  );
  expect(await within(connection()).findByRole("status")).toHaveTextContent(
    "Couldn't load the Google Drive connection. Reload the page to try again.",
  );
  expect(screen.getByText("client id field")).toBeInTheDocument();
});

test("without a client, Connect is shown disabled and says what to save first", async () => {
  show(status({ configured: false }));
  const connect = await screen.findByRole("button", {
    name: "Connect Google Drive",
  });
  expect(connect).toBeDisabled();
  expect(connect).toHaveAccessibleDescription(
    "Add your client ID and secret above and save them, then connect.",
  );
  expect(within(connection()).getByText("Not set up")).toBeInTheDocument();
  expect(
    screen.getByText(
      "Connect once, and every backup also goes to a folder in your Google Drive.",
    ),
  ).toBeInTheDocument();
});

test("with unsaved credentials, Connect waits for Save", async () => {
  show(status(), { credentialsDirty: true });
  const connect = await screen.findByRole("button", {
    name: "Connect Google Drive",
  });
  expect(connect).toBeDisabled();
  expect(connect).toHaveAccessibleDescription(
    "Save first: connecting uses the saved client ID and secret.",
  );
});

test("set up: Connect is a secondary action that opens the name step, and Cancel gives focus back", async () => {
  const user = show(status());
  expect(await screen.findByText("Not connected")).toBeInTheDocument();
  const connect = screen.getByRole("button", { name: "Connect Google Drive" });
  expect(connect).toBeEnabled();
  expect(connect).not.toHaveAccessibleDescription();
  // Save stays the card's one primary.
  expect(connect.className).not.toContain("bg-primary");
  await user.click(connect);
  const dialog = screen.getByRole("dialog", { name: "Connect Google Drive" });
  expect(
    within(dialog).getByLabelText("Folder name in your Drive"),
  ).toHaveValue("finpanel backups");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(connect).toHaveFocus();
});

test("connected: the account, the folder with its link, the date, and Reconnect rightmost", async () => {
  show(CONNECTED);
  expect(
    await within(connection()).findByText("Connected"),
  ).toBeInTheDocument();
  const account = screen.getByText("Google account");
  expect(account.tagName).toBe("DT");
  expect(account.nextElementSibling).toHaveTextContent("person@example.com");
  const folder = screen.getByText("Folder");
  expect(folder.nextElementSibling).toHaveTextContent("finpanel backups");
  const open = screen.getByRole("link", { name: /open in drive/i });
  expect(open).toHaveAttribute(
    "href",
    "https://drive.google.com/drive/folders/f1",
  );
  expect(open).toHaveAttribute("target", "_blank");
  expect(open).toHaveTextContent("(opens in a new tab)");
  expect(screen.getByText("Connected on").nextElementSibling).toHaveTextContent(
    /1 October 2026/,
  );
  const buttons = within(connection()).getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual([
    "Disconnect",
    "Reconnect",
  ]);
});

test("connected without an email or a date leaves those rows out", async () => {
  show({ ...CONNECTED, email: null, connected_at: null });
  await within(connection()).findByText("Connected");
  expect(screen.queryByText("Google account")).toBeNull();
  expect(screen.queryByText("Connected on")).toBeNull();
});

test("Reconnect opens the reconnect step with the stored folder", async () => {
  const user = show(CONNECTED);
  await user.click(await screen.findByRole("button", { name: "Reconnect" }));
  const dialog = screen.getByRole("dialog", { name: "Reconnect Google Drive" });
  expect(
    within(dialog).getByText(
      'Google asks you to approve finpanel again. Backups keep going to "finpanel backups".',
    ),
  ).toBeInTheDocument();
});

test("Reconnect waits for Save while the credentials are edited; Disconnect doesn't", async () => {
  show(CONNECTED, { credentialsDirty: true });
  const reconnect = await screen.findByRole("button", { name: "Reconnect" });
  expect(reconnect).toBeDisabled();
  expect(reconnect).toHaveAccessibleDescription(
    "Save first: connecting uses the saved client ID and secret.",
  );
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeEnabled();
});

test.each([
  [
    "revoked",
    "Google Drive stopped accepting finpanel, so backups stay on this machine only. Choose Reconnect to approve finpanel again.",
  ],
  [
    "folder_missing",
    "The backup folder is gone from your Drive, so backups stay on this machine only. Choose Reconnect to create a new one.",
  ],
  [
    "client_rejected",
    "Google didn't accept this client ID and secret. Copy both again from Google Cloud, then save.",
  ],
  [
    "api_disabled",
    "The Google Drive API is off in your Google Cloud project, so backups stay on this machine only. Turn it on (step 2 of the setup guide, Turn on the Google Drive API), then choose Back up now in Admin → Backups.",
  ],
])(
  "a %s connection reads Not working and says what to do",
  async (error, sentence) => {
    server.use(
      http.get("/api/v1/backup/status", () =>
        HttpResponse.json(
          backupStatus({
            drive: { ...backupStatus().drive, connected: true, error } as never,
          }),
        ),
      ),
    );
    show(CONNECTED);
    expect(
      await within(connection()).findByText("Not working"),
    ).toBeInTheDocument();
    expect(within(connection()).getByRole("status")).toHaveTextContent(
      sentence,
    );
    expect(screen.getByText("person@example.com")).toBeInTheDocument();
  },
);

test("an upload problem is the Backups tab's: the connection stays Connected", async () => {
  server.use(
    http.get("/api/v1/backup/status", () =>
      HttpResponse.json(
        backupStatus({
          drive: {
            ...backupStatus().drive,
            connected: true,
            error: "quota_full",
          },
        }),
      ),
    ),
  );
  show(CONNECTED);
  expect(
    await within(connection()).findByText("Connected"),
  ).toBeInTheDocument();
  expect(within(connection()).queryByRole("status")).toBeNull();
});

test("Disconnect goes behind a confirmation, then says so and puts focus on Connect", async () => {
  let current: Status = CONNECTED;
  let deleted = 0;
  server.use(
    http.delete("/api/v1/integrations/google-drive", () => {
      deleted += 1;
      current = status();
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const changed = vi.fn();
  const user = show(() => current, { onConnectionChange: changed });
  await user.click(await screen.findByRole("button", { name: "Disconnect" }));
  expect(
    screen.getByText(
      "Backups stop going to Google Drive and stay on this machine only. The ones already in your Drive stay there.",
    ),
  ).toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Disconnect Google Drive" }),
  );
  expect(
    await screen.findByText("Google Drive disconnected"),
  ).toBeInTheDocument();
  expect(deleted).toBe(1);
  const connect = await screen.findByRole("button", {
    name: "Connect Google Drive",
  });
  await waitFor(() => expect(connect).toHaveFocus());
  expect(changed).toHaveBeenCalled();
});

test("a Disconnect whose status re-read fails still reads Not connected, with focus on Connect", async () => {
  let deleted = false;
  server.use(
    http.delete("/api/v1/integrations/google-drive", () => {
      deleted = true;
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("/api/v1/integrations/google-drive/status", () =>
      deleted
        ? HttpResponse.json({}, { status: 500 })
        : HttpResponse.json(CONNECTED),
    ),
  );
  render(
    <TestProviders>
      <GoogleDriveCard
        clientIdField={null}
        clientSecretField={null}
        actions={null}
        credentialsDirty={false}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Disconnect" }));
  await user.click(
    screen.getByRole("button", { name: "Disconnect Google Drive" }),
  );
  const connect = await screen.findByRole("button", {
    name: "Connect Google Drive",
  });
  expect(within(connection()).getByText("Not connected")).toBeInTheDocument();
  await waitFor(() => expect(connect).toHaveFocus());
});

test("Done after connecting puts focus on the Connection heading and reports the change", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  serveConnect(() => ({ state: "connected", interval: 1, status: CONNECTED }));
  const changed = vi.fn();
  const user = show(status(), { onConnectionChange: changed });
  await user.click(
    await screen.findByRole("button", { name: "Connect Google Drive" }),
  );
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText("ABCD-EFGH");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await user.click(await screen.findByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    within(connection()).getByRole("heading", { name: "Connection" }),
  ).toHaveFocus();
  expect(within(connection()).getByText("Connected")).toBeInTheDocument();
  expect(changed).toHaveBeenCalled();
});

test("a Cancel while a poll is out that connects anyway puts focus on the heading", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let release!: () => void;
  const out = new Promise<void>((r) => (release = r));
  serveConnect(async () => {
    await out;
    return { state: "connected", interval: 1, status: CONNECTED };
  });
  const changed = vi.fn();
  const user = show(status(), { onConnectionChange: changed });
  const connect = await screen.findByRole("button", {
    name: "Connect Google Drive",
  });
  await user.click(connect);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText("ABCD-EFGH");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(connect).toHaveFocus();
  await act(async () => release());
  await within(connection()).findByText("Connected");
  await waitFor(() =>
    expect(
      within(connection()).getByRole("heading", { name: "Connection" }),
    ).toHaveFocus(),
  );
  expect(changed).toHaveBeenCalled();
});

test("the way into the setup guide sits under the intro", () => {
  serveStatus(status());
  render(
    <TestProviders>
      <GoogleDriveCard
        clientIdField={null}
        clientSecretField={null}
        actions={null}
        credentialsDirty={false}
      />
    </TestProviders>,
  );
  // Where focus lands when the guide closes and whatever opened it is gone.
  expect(
    screen.getByRole("button", { name: "Set up Google Drive: step by step" }),
  ).toHaveAttribute("data-guide-entry", "google-drive");
});
