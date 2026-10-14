import { render, screen } from "@testing-library/react";
import { backupRun, backupStatus } from "@/features/backup/fixtures";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { CriticalBanner } from "./CriticalBanner";

test("a failed backup puts the data at risk, so the banner lists it with a way to fix it", async () => {
  server.use(
    http.get("/api/v1/backup/status", () =>
      HttpResponse.json(
        backupStatus({
          alert: "failed",
          last_run: backupRun({ status: "failed", error: "Invented reason." }),
        }),
      ),
    ),
  );
  render(
    <TestProviders>
      <CriticalBanner />
    </TestProviders>,
  );
  expect(
    await screen.findByText("Automatic backup failed"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Fix: Automatic backup failed" }),
  ).toHaveAttribute("href", "/admin/backups");
});
