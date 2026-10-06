import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
import { planFixture } from "./fixtures";
import { renderPlan } from "./testing";

const status = async () =>
  within(await screen.findByRole("status", { name: /plan status/i }));

const income = () => {
  const first = planFixture().incomes[0];
  if (!first) throw new Error("fixture has an income");
  return first;
};

test("waiting lists each income with its estimate and starts anyway", async () => {
  let started = false;
  server.use(
    http.post("/api/v1/plan/:month/start-anyway", () => {
      started = true;
      return HttpResponse.json(planFixture({ status: "ready" }));
    }),
  );
  const { user } = renderPlan();
  const card = await screen.findByRole("region", {
    name: /waiting for income/i,
  });
  expect(within(card).getByText("Salary")).toBeInTheDocument();
  expect(
    within(card).getByRole("textbox", { name: /salary amount/i }),
  ).toHaveValue("2000.00");
  expect(
    within(card).getByText(/^not arrived yet · estimate, based on 3 months$/i),
  ).toBeInTheDocument();
  expect(
    within(card).getByText(
      "Plan now with these estimates. They stay on the plan until the money arrives.",
    ),
  ).toBeInTheDocument();
  await user.click(within(card).getByRole("button", { name: /start anyway/i }));
  expect(started).toBe(true);
  expect((await status()).getByText(/ready to split/i)).toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: /waiting for income/i }),
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: /available to split/i }),
    ).toHaveFocus(),
  );
});

test("an income that arrived shows its amount and no input", async () => {
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          incomes: [
            {
              ...income(),
              arrived: true,
              arrived_amount: "2013.40",
            },
          ],
        }),
      ),
    ),
  );
  renderPlan();
  const card = await screen.findByRole("region", {
    name: /waiting for income/i,
  });
  expect(within(card).getByText("€2,013.40")).toBeInTheDocument();
  expect(
    within(card).getByText("Arrived · already in the balance"),
  ).toBeInTheDocument();
  expect(within(card).queryByRole("textbox")).not.toBeInTheDocument();
});

test("an income's amount is overridden for this month and can go back to the estimate", async () => {
  const bodies: unknown[] = [];
  server.use(
    http.put("/api/v1/plan/:month/lines/:rule", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  const card = await screen.findByRole("region", {
    name: /waiting for income/i,
  });
  const input = within(card).getByRole("textbox", { name: /salary amount/i });
  await user.clear(input);
  await user.type(input, "1900.50{enter}");
  expect(bodies).toEqual([{ amount: "1900.50", included: true }]);
});

test("an invalid income amount shows an error and sends nothing", async () => {
  let calls = 0;
  server.use(
    http.put("/api/v1/plan/:month/lines/:rule", () => {
      calls += 1;
      return HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  const card = await screen.findByRole("region", {
    name: /waiting for income/i,
  });
  const input = within(card).getByRole("textbox", { name: /salary amount/i });
  await user.clear(input);
  await user.type(input, "abc{enter}");
  expect(
    await within(card).findByText(/enter an amount like 2000/i),
  ).toBeInTheDocument();
  expect(calls).toBe(0);
});

test("an overridden income offers the estimate again", async () => {
  const bodies: unknown[] = [];
  server.use(
    http.get("/api/v1/plan/:month", () =>
      HttpResponse.json(
        planFixture({
          incomes: [
            {
              ...income(),
              amount: "1800.00",
              overridden: true,
            },
          ],
        }),
      ),
    ),
    http.put("/api/v1/plan/:month/lines/:rule", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(planFixture());
    }),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /use the estimate for salary/i }),
  );
  expect(bodies).toEqual([{ amount: null, included: true }]);
});

test("a failed start shows the error under the button", async () => {
  server.use(
    http.post("/api/v1/plan/:month/start-anyway", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "Conflict",
          status: 409,
          detail: "Can't start yet",
        },
        { status: 409 },
      ),
    ),
  );
  const { user } = renderPlan();
  await user.click(
    await screen.findByRole("button", { name: /start anyway/i }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /can't start yet/i,
  );
});
