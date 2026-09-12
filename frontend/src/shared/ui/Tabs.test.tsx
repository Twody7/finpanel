import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tabs, tabId, tabPanelId } from "./Tabs";

const TABS = [
  { key: "general", label: "General" },
  { key: "security", label: "Security" },
  { key: "jobs", label: "Jobs" },
];

function Harness() {
  const [value, setValue] = useState("general");
  return (
    <>
      <Tabs tabs={TABS} value={value} onChange={setValue} />
      <div
        role="tabpanel"
        id={tabPanelId(value)}
        aria-labelledby={tabId(value)}
        tabIndex={0}
      >
        {value} panel
      </div>
    </>
  );
}

test("each tab points at its panel and only the selected one is in the tab order", () => {
  render(<Harness />);
  const [general, security] = screen.getAllByRole("tab");
  expect(general).toHaveAttribute("aria-controls", "panel-general");
  expect(general).toHaveAttribute("tabindex", "0");
  expect(security).toHaveAttribute("tabindex", "-1");
  expect(screen.getByRole("tabpanel")).toHaveAttribute(
    "aria-labelledby",
    "tab-general",
  );
});

test("the arrow keys move selection and focus along the strip", async () => {
  render(<Harness />);
  const user = userEvent.setup();
  await user.tab();
  expect(screen.getByRole("tab", { name: "General" })).toHaveFocus();
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Security" })).toHaveFocus();
  expect(screen.getByRole("tab", { name: "Security" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("tabpanel")).toHaveTextContent("security panel");
  await user.keyboard("{End}");
  expect(screen.getByRole("tab", { name: "Jobs" })).toHaveFocus();
  await user.keyboard("{Home}");
  expect(screen.getByRole("tab", { name: "General" })).toHaveFocus();
  // Wraps rather than dead-ending.
  await user.keyboard("{ArrowLeft}");
  expect(screen.getByRole("tab", { name: "Jobs" })).toHaveFocus();
});
