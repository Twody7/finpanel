import { render, screen } from "@testing-library/react";
import { Badge } from "./Badge";

// Neutral used to share the colour of the cards it sat on (e.g. the 2FA card's "Not enabled"
// badge), so it had no visible fill at all. Cards are bg-surface now; the badge needs a
// ground of its own plus an outline.
test("the neutral tone has its own ground, distinct from the card surface", () => {
  render(<Badge tone="neutral">Not enabled</Badge>);
  const badge = screen.getByText("Not enabled").closest("span.inline-flex");
  expect(badge).toHaveClass("bg-surface-subtle", "ring-1");
  expect(badge).not.toHaveClass("bg-surface");
});

// Tone tints are too light for their own colour as text (danger on a danger tint is ~4.1:1),
// so badge text stays in the body colour and the tint and outline carry the tone.
test("tone badges keep body-coloured text on a tinted ground", () => {
  render(<Badge tone="danger">Failed</Badge>);
  const badge = screen.getByText("Failed").closest("span.inline-flex");
  expect(badge).toHaveClass("text-text", "bg-danger/10");
});
