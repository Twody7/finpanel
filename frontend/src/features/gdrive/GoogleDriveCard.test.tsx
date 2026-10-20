import { render, screen, waitFor, within } from "@testing-library/react";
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
  { credentialsDirty = false }: { credentialsDirty?: boolean } = {},
) {
  serveStatus(s);
  render(
    <TestProviders>
      <GoogleDriveCard
        clientIdField={<p>client id field</p>}
        clientSecretField={<p>client secret field</p>}
        actions={<p>save row</p>}
        credentialsDirty={credentialsDirty}
      />
    </TestProviders>,
  );
  return userEvent.setup();
}

const connection = () => screen.getByRole("region", { name: /^connection/i });

test("while loading, the connection section is busy and keeps its shape", () => {
  show(status());
  expect(connection()).toHaveAttribute("aria-busy", "true");
  expect(
    screen.queryByRole("button", { name: "Connect Google Drive" }),
  ).toBeNull();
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
    "Google didn't accept this client ID and secret. Copy both again from your OAuth client, then save.",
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
  const user = show(() => current);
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
});

test("a guide slot sits under the intro", () => {
  serveStatus(status());
  render(
    <TestProviders>
      <GoogleDriveCard
        clientIdField={null}
        clientSecretField={null}
        actions={null}
        credentialsDirty={false}
        guide={<button type="button">the guide</button>}
      />
    </TestProviders>,
  );
  expect(screen.getByRole("button", { name: "the guide" })).toBeInTheDocument();
});
