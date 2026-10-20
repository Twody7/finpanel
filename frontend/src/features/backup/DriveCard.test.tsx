import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import type { BackupStatus } from "./useBackup";
import { backupStatus } from "./fixtures";
import { DriveCard, keepText } from "./DriveCard";

const MINUTE = 60_000;
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const FILE = "finpanel-auto-20261019-030000-000001.sql.enc";

const drive = (over: Partial<BackupStatus["drive"]> = {}): BackupStatus =>
  backupStatus({
    drive: {
      ...backupStatus().drive,
      connected: true,
      folder_name: "Invented backups",
      folder_url: "https://drive.google.com/drive/folders/f1",
      ...over,
    },
  });

/** The card with its keep draft held by a parent, as the Backups tab holds it. */
function Harness({ status }: { status: BackupStatus }) {
  const [keep, setKeep] = useState(() => keepText(status.drive.keep));
  return <DriveCard status={status} keep={keep} onKeepChange={setKeep} />;
}

const show = (status: BackupStatus) =>
  render(
    <TestProviders>
      <Harness status={status} />
    </TestProviders>,
  );

const card = () => screen.getByRole("region", { name: /Google Drive/ });

/** One Stat (label, value, note) by its label. */
const stat = (label: string) =>
  within(screen.getByText(label, { selector: "dt" }).parentElement!);

describe("not connected", () => {
  test("says backups stay here, and leads to Integrations with a button-styled link", () => {
    show(backupStatus());
    expect(within(card()).getByText("Not connected")).toBeVisible();
    expect(
      screen.getByText(
        "Send each backup to your own Google Drive too, so losing this machine doesn't lose your data.",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Backups stay on this machine only. Connect Google Drive in Admin → Integrations to keep a copy somewhere else.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Go to Integrations" }),
    ).toHaveAttribute("href", "/admin/integrations");
    expect(screen.queryByLabelText("Backups kept on Google Drive")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

describe("connected", () => {
  test("nothing sent yet: None yet, and the count isn't known", () => {
    show(drive());
    expect(within(card()).getByText("Connected")).toBeVisible();
    expect(
      screen.getByText(
        "Each backup also goes to a folder in your Google Drive, encrypted with your encryption key.",
      ),
    ).toBeVisible();
    const last = stat("Last backup on Google Drive");
    expect(last.getByText("None yet")).toBeVisible();
    expect(
      last.getByText(
        "Nothing sent yet. The next backup goes there, or press Back up now.",
      ),
    ).toBeVisible();
    const count = stat("Backups on Google Drive");
    expect(count.getByText("Not known yet")).toBeVisible();
    expect(
      count.getByText("Counted when the next backup arrives."),
    ).toBeVisible();
  });

  test("with an upload: the last backup, how many are there, and the folder", () => {
    show(
      drive({
        last_file: FILE,
        last_uploaded_at: ago(2 * 3_600_000),
        count: 2,
      }),
    );
    expect(within(card()).getByText("Connected")).toBeVisible();
    const last = stat("Last backup on Google Drive");
    expect(last.getByText("2 hours ago")).toBeVisible();
    expect(last.getByText(/UTC · .+ on this device$/)).toBeVisible();
    // Breaks only between its parts ("-", "."), never inside "sql.enc" (QA at 1440 px).
    const file = last.getByText(FILE);
    expect(file).not.toHaveClass("break-all");
    expect(file.querySelectorAll("wbr")).toHaveLength(
      FILE.match(/[-.]/g)!.length,
    );
    const count = stat("Backups on Google Drive");
    expect(count.getByText("2")).toBeVisible();
    expect(count.getByText("Keeps the newest 2")).toBeVisible();
    expect(screen.getByText("Invented backups")).toBeVisible();
    const open = screen.getByRole("link", { name: /open in drive/i });
    expect(open).toHaveAttribute(
      "href",
      "https://drive.google.com/drive/folders/f1",
    );
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAccessibleName(/opens in a new tab/);
    expect(within(card()).queryByRole("status")).toBeNull();
  });
});

describe("problems", () => {
  test("a retry pending says when it tries again", () => {
    show(
      drive({
        error: "unreachable",
        error_during: "upload",
        error_at: ago(MINUTE),
        retry_at: ahead(9 * MINUTE + 30_000),
      }),
    );
    expect(within(card()).getByText("Trying again")).toBeVisible();
    const alert = within(card()).getByRole("status");
    expect(alert).toHaveTextContent(
      /^finpanel couldn't reach Google Drive\. It tries again in (9|10) minutes\.$/,
    );
    // The minutes tick in place without being announced again: only a change of state is.
    const when = within(alert).getByText(/^in (9|10) minutes$/);
    expect(when).toHaveAttribute("aria-live", "off");
    expect(
      screen.queryByRole("link", { name: "Go to Integrations" }),
    ).toBeNull();
  });

  test("a retry whose time has come says it's trying now", () => {
    show(
      drive({
        error: "unreachable",
        error_during: "upload",
        error_at: ago(20 * MINUTE),
        retry_at: ago(MINUTE),
      }),
    );
    expect(
      screen.getByText(
        "finpanel couldn't reach Google Drive. It's trying again now.",
      ),
    ).toBeVisible();
  });

  test("unreachable with no retry left waits for the next backup", () => {
    show(
      drive({ error: "unreachable", error_during: "upload", error_at: ago(1) }),
    );
    expect(within(card()).getByText("Last backup not sent")).toBeVisible();
    expect(
      screen.getByText(
        "finpanel couldn't reach Google Drive. It tries again with the next backup.",
      ),
    ).toBeVisible();
  });

  test("a revoked grant is Not working, and leads to Integrations from the alert", () => {
    show(drive({ error: "revoked", error_during: "upload", error_at: ago(1) }));
    expect(within(card()).getByText("Not working")).toBeVisible();
    const alert = within(card()).getByRole("status");
    expect(alert).toHaveTextContent(
      "Google Drive stopped accepting finpanel. Reconnect in Admin → Integrations.",
    );
    expect(
      within(alert).getByRole("link", { name: "Go to Integrations" }),
    ).toHaveAttribute("href", "/admin/integrations");
  });

  test("a full Drive is Not working, with no link: the folder is right below", () => {
    show(
      drive({ error: "quota_full", error_during: "upload", error_at: ago(1) }),
    );
    expect(within(card()).getByText("Not working")).toBeVisible();
    expect(
      within(within(card()).getByRole("status")).queryByRole("link"),
    ).toBeNull();
  });

  test.each([
    ["Not working", "revoked"],
    ["Last backup not sent", "gave_up"],
  ] as const)(
    "%s before anything arrived makes no promise about the next backup",
    (badge, error) => {
      show(drive({ error, error_during: "upload", error_at: ago(1) }));
      expect(within(card()).getByText(badge)).toBeVisible();
      const last = stat("Last backup on Google Drive");
      expect(last.getByText("None yet")).toBeVisible();
      expect(screen.queryByText(/The next backup goes there/)).toBeNull();
    },
  );

  test("retries given up: Last backup not sent, and what to do", () => {
    show(drive({ error: "gave_up", error_during: "upload", error_at: ago(1) }));
    expect(within(card()).getByText("Last backup not sent")).toBeVisible();
    expect(
      screen.getByText(
        "A backup didn't reach Google Drive, and finpanel has stopped retrying it. Check that the computer finpanel runs on is online, then press Back up now or wait for the next backup.",
      ),
    ).toBeVisible();
  });

  test("old backups not deleted: still Connected, and it says the newest arrived", () => {
    show(
      drive({
        last_file: FILE,
        last_uploaded_at: ago(MINUTE),
        count: null,
        error: "unreachable",
        error_during: "cleanup",
        error_at: ago(MINUTE),
      }),
    );
    expect(within(card()).getByText("Connected")).toBeVisible();
    expect(
      screen.getByText(
        "The newest backup reached Google Drive, but older ones there couldn't be deleted. finpanel tries again after the next backup.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/couldn't reach Google Drive/)).toBeNull();
  });
});

describe("Backups kept on Google Drive", () => {
  test("is checked on leaving the field, follows the typing, and saves through settings", async () => {
    const puts: unknown[] = [];
    server.use(
      http.put("/api/v1/settings/:key", async ({ params, request }) => {
        puts.push([
          params.key,
          ((await request.json()) as { value: unknown }).value,
        ]);
        return HttpResponse.json({});
      }),
    );
    show(drive({ keep: 2 }));
    const user = userEvent.setup();
    const field = screen.getByLabelText("Backups kept on Google Drive");
    expect(field).toHaveAccessibleDescription(
      "1 to 30, counted apart from the backups kept on this machine. After each new backup arrives, older ones in the folder are deleted.",
    );
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    await user.clear(field);
    await user.type(field, "31");
    expect(screen.queryByText("Enter a whole number from 1 to 30.")).toBeNull();
    await user.tab();
    expect(
      screen.getByText("Enter a whole number from 1 to 30."),
    ).toBeVisible();
    await user.clear(field);
    await user.type(field, "3");
    expect(screen.queryByText("Enter a whole number from 1 to 30.")).toBeNull();
    await user.click(save);
    await vi.waitFor(() => expect(puts).toEqual([["backup.drive_keep", 3]]));
    expect(save).toHaveFocus();
  });

  test("a submit attempt shows what's wrong", async () => {
    show(drive({ keep: 2 }));
    const user = userEvent.setup();
    const field = screen.getByLabelText("Backups kept on Google Drive");
    await user.clear(field);
    expect(screen.queryByText("Enter a whole number from 1 to 30.")).toBeNull();
    await user.type(field, "{Enter}");
    expect(
      screen.getByText("Enter a whole number from 1 to 30."),
    ).toBeVisible();
  });

  test("an invalid saved number says so in this card, and starts empty", async () => {
    const puts: unknown[] = [];
    server.use(
      http.put("/api/v1/settings/:key", async ({ params, request }) => {
        puts.push([
          params.key,
          ((await request.json()) as { value: unknown }).value,
        ]);
        return HttpResponse.json({});
      }),
    );
    show({
      ...drive({ keep: null }),
      invalid_settings: ["backup.drive_keep"],
    });
    expect(
      within(card()).getByText(
        "The saved number of backups kept on Google Drive isn't a whole number from 1 to 30, so nothing is deleted from Drive. Enter one and save.",
      ),
    ).toBeVisible();
    const field = screen.getByLabelText("Backups kept on Google Drive");
    expect(field).toHaveValue(null);
    expect(
      stat("Backups on Google Drive").queryByText(/Keeps the newest/),
    ).toBeNull();
    const user = userEvent.setup();
    await user.type(field, "2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(puts).toEqual([["backup.drive_keep", 2]]));
  });
});
