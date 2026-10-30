import { render, screen } from "@testing-library/react";
import { ReviewStep } from "./ReviewStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

function renderReview(household: "done" | "skipped" = "done") {
  render(
    <TestProviders>
      <ReviewStep
        steps={["household", "integrations"]}
        outcome={{ household, integrations: "skipped" }}
        onEdit={vi.fn()}
      />
    </TestProviders>,
  );
}

const children = (names: string[], enabled = true) =>
  server.use(
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({
        enabled,
        children: names.map((name, i) => ({
          id: `c${i}`,
          name,
          holdings: 0,
          accounts: 0,
        })),
      }),
    ),
  );

test("the Household row names the children", async () => {
  children(["Leo", "Mira"]);
  renderReview();
  expect(await screen.findByText("Children · Leo, Mira")).toBeInTheDocument();
});

test("children on with no names says so", async () => {
  children([]);
  renderReview();
  expect(await screen.findByText("Children's savings on")).toBeInTheDocument();
});

test("nothing is said while children are off", async () => {
  children([], false);
  renderReview();
  await screen.findByText("Review");
  expect(screen.queryByText(/children/i)).not.toBeInTheDocument();
});
