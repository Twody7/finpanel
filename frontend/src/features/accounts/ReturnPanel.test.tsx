import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { ReturnPanel } from "./ReturnPanel";

// TestProviders mounts ToastProvider, which always renders an empty aria-live="polite"
// role="status" region (by design: the live region must exist before the first toast for
// screen readers to announce it). findByRole("status") alone would therefore match two
// elements, so the panel under test is picked out as the one that actually has content.
async function findStatusPanel() {
  const candidates = await screen.findAllByRole("status");
  const panel = candidates.find((el) => el.textContent);
  if (!panel) throw new Error("no non-empty status region found");
  return panel;
}

test("a successful return is a persistent status panel, not a toast", async () => {
  render(
    <ReturnPanel
      connectedId="c1"
      errorCode={null}
      bankName="Mock ASPSP"
      accountCount={2}
      onRetry={() => {}}
    />,
    { wrapper: TestProviders },
  );
  const panel = await findStatusPanel();
  expect(panel).toHaveTextContent(/connected to mock aspsp/i);
  // The interesting state lasts minutes; a 5-second toast is the wrong container.
  expect(panel).toHaveTextContent(/first sync is running/i);
  // Focus moves to the heading: a full page load starts focus at the top of the document
  // while the news is halfway down the page.
  expect(panel.querySelector("h3")).toHaveFocus();
});

test("cancelling at the bank is information, not an error", async () => {
  render(
    <ReturnPanel
      connectedId={null}
      errorCode="state_used"
      bankName={null}
      accountCount={0}
      onRetry={() => {}}
    />,
    { wrapper: TestProviders },
  );
  // Not role="alert" and not red: the user chose to stop.
  const panel = await findStatusPanel();
  expect(panel).toHaveTextContent(/nothing was connected/i);
  expect(
    screen.getByRole("button", { name: /try again/i }),
  ).toBeInTheDocument();
});

test("a redirect-url mismatch shows the callback URL to copy, rather than linking away", async () => {
  render(
    <ReturnPanel
      connectedId={null}
      errorCode="not_configured"
      bankName={null}
      accountCount={0}
      onRetry={() => {}}
    />,
    { wrapper: TestProviders },
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /callback url isn't registered/i,
  );
  // Registering that URL happens outside finpanel and is the likeliest first-run failure,
  // so the URL and its copy button are inlined here.
  expect(
    await screen.findByText("https://finpanel.example/api/v1/banking/callback"),
  ).toBeInTheDocument();
});

test("an unmapped code still gets a sentence, with the code only as small print", async () => {
  render(
    <ReturnPanel
      connectedId={null}
      errorCode="weird_code"
      bankName={null}
      accountCount={0}
      onRetry={() => {}}
    />,
    { wrapper: TestProviders },
  );
  const panel = await screen.findByRole("alert");
  expect(panel).toHaveTextContent(/couldn't finish connecting/i);
  expect(panel).toHaveTextContent("weird_code");
});
