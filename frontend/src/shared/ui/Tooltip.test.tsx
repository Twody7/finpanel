import { render, screen } from "@testing-library/react";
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
