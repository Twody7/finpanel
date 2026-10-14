import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { planAccountFixture } from "./fixtures";
import { RoleEditor } from "./RoleEditor";
import type { PlanAccount } from "./api";

const ui = (account: PlanAccount) => (
  <TestProviders>
    <RoleEditor account={account} base="EUR" othersTotal="0" />
  </TestProviders>
);

describe("the draft follows what is saved, not the account object", () => {
  test("a refetch that only changes the balance keeps a half-edited role", async () => {
    const user = userEvent.setup();
    const { rerender } = render(ui(planAccountFixture({ role: null })));
    await user.selectOptions(screen.getByLabelText("Role"), "everyday");
    await user.type(screen.getByLabelText("Buffer"), "250");

    rerender(ui(planAccountFixture({ role: null, balance: "999.00" })));

    expect(screen.getByLabelText("Role")).toHaveValue("everyday");
    expect(screen.getByLabelText("Buffer")).toHaveValue("250");
  });

  test("a changed saved role starts the draft again", async () => {
    const user = userEvent.setup();
    const { rerender } = render(ui(planAccountFixture({ role: null })));
    await user.selectOptions(screen.getByLabelText("Role"), "everyday");

    rerender(
      ui(planAccountFixture({ role: "savings", share: "10", balance: "5.00" })),
    );

    expect(screen.getByLabelText("Role")).toHaveValue("savings");
  });
});
