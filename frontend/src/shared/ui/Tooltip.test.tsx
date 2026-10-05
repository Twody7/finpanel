import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tooltip } from "./Tooltip";

test("keyboard focus shows the tooltip at once and Esc dismisses it", async () => {
  render(
    <Tooltip label="Keep sidebar open">
      <button type="button" aria-label="Keep sidebar open">
        pin
      </button>
    </Tooltip>,
  );
  const user = userEvent.setup();
  await user.tab();
  // Decoration for sighted users only: the button's own name already says it.
  const tip = screen.getByText("Keep sidebar open", { selector: "span" });
  expect(tip).toHaveAttribute("aria-hidden", "true");
  await user.keyboard("{Escape}");
  expect(
    screen.queryByText("Keep sidebar open", { selector: "span" }),
  ).not.toBeInTheDocument();
});

test("the wrapped control still gets its own click", async () => {
  const onClick = vi.fn();
  render(
    <Tooltip label="Pin">
      <button type="button" onClick={onClick}>
        pin
      </button>
    </Tooltip>,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "pin" }));
  expect(onClick).toHaveBeenCalledTimes(1);
});

test("side=top centres the tip above its anchor", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue({
      top: 200,
      bottom: 220,
      left: 100,
      right: 160,
      width: 60,
      height: 20,
      x: 100,
      y: 200,
      toJSON: () => ({}),
    });
  render(
    <Tooltip label="Bank still processing" side="top">
      <button type="button">pending</button>
    </Tooltip>,
  );
  await userEvent.setup().hover(screen.getByRole("button"));
  const tip = await screen.findByText("Bank still processing", {
    selector: "span",
  });
  expect(tip).toHaveStyle({ left: "130px", top: "192px" });
  expect(tip).toHaveClass("-translate-x-1/2", "-translate-y-full");
  rect.mockRestore();
});

test("hoverOnly shows on hover alone, never on focus", async () => {
  render(
    <Tooltip label="Set by rule “edp”" hoverOnly>
      <span>Rule</span>
    </Tooltip>,
  );
  const user = userEvent.setup();
  const badge = screen.getByText("Rule");
  badge.focus();
  expect(
    screen.queryByText("Set by rule “edp”", { selector: "span" }),
  ).not.toBeInTheDocument();
  await user.hover(badge);
  expect(
    await screen.findByText("Set by rule “edp”", { selector: "span" }),
  ).toBeInTheDocument();
  await user.unhover(badge);
  expect(
    screen.queryByText("Set by rule “edp”", { selector: "span" }),
  ).not.toBeInTheDocument();
});

test("the wrapped element keeps its own ref and focus handlers", async () => {
  const ref = createRef<HTMLButtonElement>();
  const onFocus = vi.fn();
  render(
    <Tooltip label="Pin">
      <button type="button" ref={ref} onFocus={onFocus}>
        pin
      </button>
    </Tooltip>,
  );
  expect(ref.current).toBe(screen.getByRole("button", { name: "pin" }));
  await userEvent.setup().tab();
  expect(onFocus).toHaveBeenCalledTimes(1);
});

test("follow puts the tip over the pointer and keeps it there, with no sliding entrance", async () => {
  vi.useFakeTimers();
  render(
    <Tooltip label="This month 10 €" side="top" hoverOnly follow>
      <div data-testid="bar" style={{ width: 400 }} />
    </Tooltip>,
  );
  const bar = screen.getByTestId("bar");
  fireEvent.mouseEnter(bar, { clientX: 120 });
  act(() => vi.advanceTimersByTime(500));
  const tip = screen.getByText("This month 10 €", { selector: "span" });
  expect(tip.style.left).toBe("120px");
  // An opacity-only fade: a transform animation would fight the tip's own placement.
  expect(tip.className).toContain("animate-fade-in");
  fireEvent.mouseMove(bar, { clientX: 260 });
  expect(tip.style.left).toBe("260px");
  vi.useRealTimers();
});
