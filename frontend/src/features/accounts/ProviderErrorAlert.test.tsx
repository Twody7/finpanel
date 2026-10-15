import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/shared/api/errors";
import { GuidePanelHost, useGuide } from "@/app/guide";
import { TestProviders } from "@/test/providers";
import { ProviderErrorAlert } from "./ProviderErrorAlert";

function GuideStep() {
  const { open, stepId } = useGuide();
  return <p>guide: {open ? stepId : "closed"}</p>;
}

function renderAlert(error: unknown, onOpenGuide?: () => void) {
  render(
    <TestProviders>
      <ProviderErrorAlert error={error} onOpenGuide={onOpenGuide} />
      <GuideStep />
      <GuidePanelHost />
    </TestProviders>,
  );
}

test.each([
  ["a refused redirect URL", "redirect-not-allowed"],
  ["a misconfigured application", "provider-misconfigured"],
])(
  "%s offers one way on: the setup guide, at its troubleshooting part",
  async (_case, type) => {
    const onOpenGuide = vi.fn();
    renderAlert(new ApiError(409, type, "Refused", "Refused."), onOpenGuide);
    // The guide opens on Integrations: a second link there would go to the same place.
    expect(screen.queryByRole("link")).not.toBeInTheDocument();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Open the setup guide" }));
    expect(screen.getByText("guide: troubleshoot")).toBeInTheDocument();
    expect(
      screen.getByRole("complementary", { name: "Set up Enable Banking" }),
    ).toBeInTheDocument();
    // A dialog around the alert closes first, or its backdrop would cover the panel.
    expect(onOpenGuide).toHaveBeenCalledTimes(1);
  },
);

test("any other error has no guide button", () => {
  renderAlert(new ApiError(500, "internal", "Oops", "Oops."));
  expect(
    screen.queryByRole("button", { name: "Open the setup guide" }),
  ).not.toBeInTheDocument();
});
