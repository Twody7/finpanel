import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HouseholdStep } from "./HouseholdStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

test("shows the API error and does not advance when saving fails", async () => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
      }),
    ),
    http.patch("/api/v1/household", () =>
      problem(422, "validation-error", "base_currency: invalid"),
    ),
  );
  const onDone = vi.fn();
  render(
    <TestProviders>
      <HouseholdStep onDone={onDone} onSkip={vi.fn()} onFinishLater={vi.fn()} />
    </TestProviders>,
  );
  await screen.findByDisplayValue("My household");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /save & continue/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /base_currency: invalid/i,
  );
  expect(onDone).not.toHaveBeenCalled();
});
