import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TotpEnrolment } from "./TotpEnrolment";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

// jsdom computes no geometry, so "this button is 1200px wide" is not observable here. What
// once broke a full-width bar here was `flex flex-col` (default `align-items: stretch`) on the
// branch's container plus an uncapped `Button` - so these tests assert the structural fix
// instead: the container carries `items-start`, and a button that sits in a
// `justify-between` status row carries `w-fit`.

function flexColContainer(el: Element): HTMLElement {
  // Walk up to the nearest ancestor whose own class list is the `flex flex-col ...`
  // container (as opposed to a nested row like the status/action or confirm row).
  const node: HTMLElement | null = el.closest(".flex.flex-col");
  if (!node) throw new Error("no flex-col ancestor found");
  return node;
}

test("not-enrolled state: container has items-start, and the Enable button is w-fit", async () => {
  render(
    <TestProviders>
      <TotpEnrolment enabled={false} />
    </TestProviders>,
  );
  expect(screen.getByText("Not enabled")).toBeInTheDocument();
  expect(
    screen.getByText(
      "Add a second step to signing in: a code from an authenticator app on your phone.",
    ),
  ).toBeInTheDocument();
  const enableButton = screen.getByRole("button", {
    name: "Enable two-factor authentication",
  });
  const container = flexColContainer(enableButton);
  expect(container.className).toContain("items-start");
  expect(enableButton.className).toContain("w-fit");
});

test("enrolling: the QR/code-entry container has items-start", async () => {
  server.use(
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:a@b.c?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
  );
  render(
    <TestProviders>
      <TotpEnrolment enabled={false} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "Enable two-factor authentication" }),
  );
  const confirmButton = await screen.findByRole("button", {
    name: "Confirm",
  });
  const container = flexColContainer(confirmButton);
  expect(container.className).toContain("items-start");
});

test("enabled state: shows a positive badge and offers no way to turn 2FA off", async () => {
  render(
    <TestProviders>
      <TotpEnrolment enabled={true} />
    </TestProviders>,
  );
  const badge = screen.getByText("Enabled");
  expect(
    screen.getByText(
      "You'll be asked for a code from your authenticator app after your password.",
    ),
  ).toBeInTheDocument();
  expect(flexColContainer(badge).className).toContain("items-start");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("recovery codes state: the container has items-start so Copy codes and Done shrink to their labels", async () => {
  server.use(
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:a@b.c?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
    http.post("/api/v1/auth/totp/confirm", () =>
      HttpResponse.json({ recovery_codes: ["aaaa-bbbb-cccc"] }),
    ),
  );
  render(
    <TestProviders>
      <TotpEnrolment enabled={false} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "Enable two-factor authentication" }),
  );
  await user.type(screen.getByLabelText(/authentication code/i), "123456");
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  const copyButton = await screen.findByRole("button", {
    name: "Copy codes",
  });
  const container = flexColContainer(copyButton);
  expect(container.className).toContain("items-start");
  const doneButton = screen.getByRole("button", { name: "Done" });
  expect(flexColContainer(doneButton)).toBe(container);
});

test("required: asks for the QR at once, with a square placeholder, and Try again after a failure", async () => {
  let attempts = 0;
  server.use(
    http.post("/api/v1/auth/totp/enroll", () => {
      attempts += 1;
      return attempts === 1
        ? HttpResponse.json(
            { type: "about:blank", title: "Boom", status: 500, detail: "" },
            { status: 500 },
          )
        : HttpResponse.json({
            otpauth_uri:
              "otpauth://totp/finpanel:a?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
          });
    }),
  );
  render(
    <TestProviders>
      <TotpEnrolment enabled={false} required />
    </TestProviders>,
  );
  // Nothing to switch on: it is the only way forward.
  expect(screen.queryByText("Not enabled")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Enable two-factor authentication" }),
  ).not.toBeInTheDocument();
  expect(screen.getByTestId("totp-qr-loading")).toHaveClass("h-56", "w-56");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByTestId("totp-secret")).toHaveTextContent(
    "JBSWY3DPEHPK3PXP",
  );
  expect(attempts).toBe(2);
});

test("required: the last button carries the caller's label and hands over", async () => {
  server.use(
    http.post("/api/v1/auth/totp/enroll", () =>
      HttpResponse.json({
        otpauth_uri:
          "otpauth://totp/finpanel:a?secret=JBSWY3DPEHPK3PXP&issuer=finpanel",
      }),
    ),
    http.post("/api/v1/auth/totp/confirm", () =>
      HttpResponse.json({ recovery_codes: ["aaaa-1111"] }),
    ),
  );
  const onDone = vi.fn();
  render(
    <TestProviders>
      <TotpEnrolment
        enabled={false}
        required
        doneLabel="Open finpanel"
        onDone={onDone}
      />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(
    await screen.findByLabelText("Authentication code"),
    "123456",
  );
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await user.click(
    await screen.findByRole("checkbox", { name: "I have saved these codes" }),
  );
  await user.click(screen.getByRole("button", { name: "Open finpanel" }));
  expect(onDone).toHaveBeenCalledTimes(1);
  // The codes stay up while the caller moves on.
  expect(screen.getByTestId("recovery-code")).toBeInTheDocument();
});
