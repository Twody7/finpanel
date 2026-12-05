import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { registerModalSlot } from "./modalLayer";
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

// The first test shows Tab opening it; jsdom's own :focus-visible bookkeeping can't replay a
// key press after this one's programmatic focus.
test("focus the page moved by itself opens nothing until a key is pressed", async () => {
  // A focusable span, as a pending row's cell is: it matches :focus-visible on focus().
  render(
    <Tooltip label="Bank still processing" side="top">
      <span tabIndex={0}>pending</span>
    </Tooltip>,
  );
  const cell = screen.getByText("pending");
  // A fresh page (or the last thing done was a click): a list focusing its first row.
  fireEvent.mouseDown(document.body);
  act(() => cell.focus());
  expect(
    screen.queryByText("Bank still processing", { selector: "span" }),
  ).not.toBeInTheDocument();
});

test("an open tip follows its element when the page scrolls", async () => {
  let top = 200;
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(() => ({
      top,
      bottom: top + 20,
      left: 100,
      right: 160,
      width: 60,
      height: 20,
      x: 100,
      y: top,
      toJSON: () => ({}),
    }));
  render(
    <Tooltip label="Bank still processing" side="top">
      <button type="button">pending</button>
    </Tooltip>,
  );
  await userEvent.setup().hover(screen.getByRole("button"));
  const tip = await screen.findByText("Bank still processing", {
    selector: "span",
  });
  expect(tip).toHaveStyle({ top: "192px" });
  top = 80;
  fireEvent.scroll(window);
  expect(tip).toHaveStyle({ top: "72px" });
  rect.mockRestore();
});

describe("inside an open modal", () => {
  // A modal <dialog> sits in the browser's top layer: a tip left at the end of the page would
  // be under it, so it goes in the innermost open modal's slot.
  test("the tip renders in the modal's slot, and at the end of the page with none", async () => {
    const user = userEvent.setup();
    const tip = () =>
      screen.getByText("Edit Hillside flat", { selector: "span" });
    const { unmount } = render(
      <Tooltip label="Edit Hillside flat">
        <button type="button">edit</button>
      </Tooltip>,
    );
    await user.hover(screen.getByRole("button", { name: "edit" }));
    await screen.findByText("Edit Hillside flat", { selector: "span" });
    expect(tip().parentElement).toBe(document.body);
    unmount();

    const slot = document.createElement("div");
    document.body.append(slot);
    const release = registerModalSlot(slot);
    try {
      render(
        <Tooltip label="Edit Hillside flat">
          <button type="button">edit</button>
        </Tooltip>,
      );
      await user.hover(screen.getByRole("button", { name: "edit" }));
      await screen.findByText("Edit Hillside flat", { selector: "span" });
      expect(tip().parentElement).toBe(slot);
    } finally {
      release();
      slot.remove();
    }
  });
});
