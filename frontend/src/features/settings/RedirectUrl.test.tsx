import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay } from "msw";
import { RedirectUrl } from "./RedirectUrl";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

function renderUrl() {
  render(
    <TestProviders>
      <RedirectUrl />
    </TestProviders>,
  );
}

test("shows this install's redirect URL, from the server, and copies it", async () => {
  renderUrl();
  const expected = "https://finpanel.example/api/v1/banking/callback";
  expect(await screen.findByText(expected)).toBeInTheDocument();
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(screen.getByRole("button", { name: "Copy redirect URL" }));
  expect(writeText).toHaveBeenCalledWith(expected);
});

test("offers nothing to copy while the request runs", () => {
  server.use(
    http.get("/api/v1/banking/callback-url", async () => {
      await delay("infinite");
      return HttpResponse.json({
        url: "https://x.example/api/v1/banking/callback",
      });
    }),
  );
  renderUrl();
  expect(screen.getByText("Loading your redirect URL")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /copy/i }),
  ).not.toBeInTheDocument();
});

test("says what to do when the server can't tell, and never guesses from the browser", async () => {
  server.use(
    http.get("/api/v1/banking/callback-url", () =>
      problem(500, "server_error"),
    ),
  );
  renderUrl();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "finpanel couldn't read its redirect URL from the server. Reload the page.",
  );
  expect(
    screen.queryByText(window.location.origin, { exact: false }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: /copy/i }),
  ).not.toBeInTheDocument();
});
