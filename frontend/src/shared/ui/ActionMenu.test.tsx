import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActionMenu } from "./ActionMenu";

function setup(disabled = false) {
  const disconnect = vi.fn();
  const archive = vi.fn();
  const remove = vi.fn();
  render(
    <>
      <ActionMenu
        label="More actions for Kraken"
        triggerId="trigger"
        disabled={disabled}
        items={[
          { label: "Disconnect", onSelect: disconnect },
          { label: "Archive", onSelect: archive },
          {
            label: "Delete",
            onSelect: remove,
            danger: true,
            separatorBefore: true,
          },
        ]}
      />
      <button type="button">Elsewhere</button>
    </>,
  );
  const trigger = screen.getByRole("button", {
    name: "More actions for Kraken",
  });
  return { user: userEvent.setup(), trigger, disconnect, archive, remove };
}

test("the trigger says it opens a menu, and opening it focuses the first item", async () => {
  const { user, trigger } = setup();
  expect(trigger).toHaveAttribute("id", "trigger");
  expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  await user.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  const menu = screen.getByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent),
  ).toEqual(["Disconnect", "Archive", "Delete"]);
  expect(
    within(menu).getByRole("menuitem", { name: "Disconnect" }),
  ).toHaveFocus();
  // The danger item is set apart by a rule, and in the danger colour.
  expect(within(menu).getByRole("separator")).toBeInTheDocument();
  expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveClass(
    "text-danger",
  );
});

test("arrows move between the items, wrapping; Home and End jump; Escape closes back onto the trigger", async () => {
  const { user, trigger } = setup();
  trigger.focus();
  await user.keyboard("{ArrowDown}");
  const item = (name: string) => screen.getByRole("menuitem", { name });
  await waitFor(() => expect(item("Disconnect")).toHaveFocus());
  await user.keyboard("{ArrowDown}");
  expect(item("Archive")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(item("Delete")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(item("Disconnect")).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(item("Delete")).toHaveFocus();
  await user.keyboard("{Home}");
  expect(item("Disconnect")).toHaveFocus();
  await user.keyboard("{End}");
  expect(item("Delete")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
});

test("choosing an item closes the menu, gives focus back to the trigger, then acts", async () => {
  const { user, trigger, archive } = setup();
  await user.click(trigger);
  await user.keyboard("{ArrowDown}{Enter}");
  expect(archive).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
});

test("a click outside closes it", async () => {
  const { user, trigger } = setup();
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Elsewhere" }));
  expect(screen.queryByRole("menu")).toBeNull();
});

test("a disabled trigger opens nothing", async () => {
  const { user, trigger } = setup(true);
  expect(trigger).toBeDisabled();
  await user.click(trigger);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("an item's icon sits before its label, hidden from screen readers, and leaves its name alone", async () => {
  render(
    <ActionMenu
      label="More actions for Kraken"
      items={[
        {
          label: "Archive",
          icon: <svg data-testid="icon" aria-hidden="true" />,
          onSelect: () => {},
        },
      ]}
    />,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "More actions for Kraken" }),
  );
  const item = screen.getByRole("menuitem", { name: "Archive" });
  expect(item.firstElementChild).toBe(within(item).getByTestId("icon"));
});
