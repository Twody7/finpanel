import { render, screen } from "@testing-library/react";
import { Badge } from "./Badge";

// Same bug as Button's secondary: neutral used to be bg-surface-muted, the exact colour of
// the cards it is displayed on (e.g. the 2FA card's "Not enabled" badge), so it had no
// visible fill at all. It needs its own ground distinct from bg-surface-muted.
test("the neutral tone has its own ground, distinct from bg-surface-muted", () => {
  render(<Badge tone="neutral">Not enabled</Badge>);
  const badge = screen.getByText("Not enabled");
  expect(badge).toHaveClass("bg-surface");
  expect(badge).not.toHaveClass("bg-surface-muted");
});
