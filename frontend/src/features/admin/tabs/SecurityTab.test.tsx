import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SecurityTab } from "./SecurityTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

test("lists sessions, revokes one, enrols TOTP and shows recovery codes", async () => {
  let sessions = [
    {
      id: "a",
      created_at: "2026-09-01T10:00:00Z",
      last_seen_at: "2026-09-07T10:00:00Z",
      user_agent: "Firefox",
      ip: "10.0.0.1",
      current: true,
    },
    {
      id: "b",
      created_at: "2026-09-02T10:00:00Z",
      last_seen_at: "2026-09-06T10:00:00Z",
      user_agent: "Safari",
      ip: "10.0.0.2",
      current: false,
    },
  ];
  server.use(
    http.get("/api/v1/auth/session", () =>
      HttpResponse.json({
        user: {
          id: "1",
          email: "a@b.c",
          totp_enabled: false,
          setup_completed: true,
        },
        csrf_token: "t",
      }),
    ),
    http.get("/api/v1/auth/sessions", () => HttpResponse.json(sessions)),
    http.delete("/api/v1/auth/sessions/:id", ({ params }) => {
      sessions = sessions.filter((s) => s.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:a@b.c?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
    http.post("/api/v1/auth/totp/confirm", () =>
      HttpResponse.json({
        recovery_codes: ["aaaa-bbbb-cccc", "dddd-eeee-ffff"],
      }),
    ),
  );
  render(
    <TestProviders>
      <SecurityTab />
    </TestProviders>,
  );
  const user = userEvent.setup();
  expect(await screen.findByText("Safari")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /revoke safari/i }));
  await vi.waitFor(() =>
    expect(screen.queryByText("Safari")).not.toBeInTheDocument(),
  );
  await user.click(screen.getByRole("button", { name: /enable two-factor/i }));
  expect(await screen.findByText(/JBSWY3DPEHPK3PXP/)).toBeInTheDocument();
  await user.type(screen.getByLabelText(/authentication code/i), "123456");
  await user.click(screen.getByRole("button", { name: /confirm/i }));
  expect(await screen.findByText("aaaa-bbbb-cccc")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^done$/i })).toBeDisabled();
  await user.click(
    screen.getByRole("checkbox", { name: /saved these codes/i }),
  );
  expect(screen.getByRole("button", { name: /^done$/i })).toBeEnabled();
});
