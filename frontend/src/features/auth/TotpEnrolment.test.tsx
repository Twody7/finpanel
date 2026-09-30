import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TotpEnrolment } from "./TotpEnrolment";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

// jsdom computes no geometry, so "this button is 1200px wide" is not observable here. What
// broke the "Disable two-factor authentication" bar was `flex flex-col` (default
// `align-items: stretch`) on the branch's container plus an uncapped `Button` - so these
// tests assert the structural fix instead: the container carries `items-start`, and the two
// buttons that sit in a `justify-between` status row carry `w-fit`.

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

test("enabled state: shows a positive badge, an items-start container, and a w-fit Disable button", async () => {
  render(
    <TestProviders>
      <TotpEnrolment enabled={true} />
    </TestProviders>,
  );
  expect(screen.getByText("Enabled")).toBeInTheDocument();
  expect(
    screen.getByText(
      "You'll be asked for a code from your authenticator app after your password.",
    ),
  ).toBeInTheDocument();
  const disableButton = screen.getByRole("button", {
    name: "Disable two-factor authentication",
  });
  const container = flexColContainer(disableButton);
  expect(container.className).toContain("items-start");
  expect(disableButton.className).toContain("w-fit");
});

test("enabled state: confirm row reads [Cancel] then [Disable], Cancel first in DOM order", async () => {
  render(
    <TestProviders>
      <TotpEnrolment enabled={true} />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "Disable two-factor authentication" }),
  );
  const buttons = screen.getAllByRole("button");
  const cancelIndex = buttons.findIndex((b) => b.textContent === "Cancel");
  const disableIndex = buttons.findIndex((b) => b.textContent === "Disable");
  expect(cancelIndex).toBeGreaterThan(-1);
  expect(disableIndex).toBeGreaterThan(-1);
  expect(cancelIndex).toBeLessThan(disableIndex);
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
