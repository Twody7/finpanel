import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay } from "msw";
import { CallbackUrl } from "./CallbackUrl";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

test("shows the callback URL for this install and copies it", async () => {
  render(
    <TestProviders>
      <CallbackUrl />
    </TestProviders>,
  );
  const expected = "https://finpanel.example/api/v1/banking/callback";
  expect(await screen.findByText(expected)).toBeInTheDocument();

  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(screen.getByRole("button", { name: "Copy callback URL" }));
  expect(writeText).toHaveBeenCalledWith(expected);
});

test("shows no copyable URL and disables copy while the request is pending", async () => {
  server.use(
    http.get("/api/v1/banking/callback-url", async () => {
      await delay("infinite");
      return HttpResponse.json({
        url: "https://finpanel.example/api/v1/banking/callback",
      });
    }),
  );
  render(
    <TestProviders>
      <CallbackUrl />
    </TestProviders>,
  );
  expect(
    screen.getByRole("button", { name: "Copy callback URL" }),
  ).toBeDisabled();
  expect(
    screen.queryByText("https://finpanel.example/api/v1/banking/callback"),
  ).not.toBeInTheDocument();
});

test("shows an alert and disables copy when the callback URL request fails", async () => {
  server.use(
    http.get("/api/v1/banking/callback-url", () =>
      problem(500, "server_error"),
    ),
  );
  render(
    <TestProviders>
      <CallbackUrl />
    </TestProviders>,
  );
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Copy callback URL" }),
  ).toBeDisabled();
});

test("the shown URL may break after each slash, and Copy still copies it exactly", async () => {
  render(
    <TestProviders>
      <CallbackUrl />
    </TestProviders>,
  );
  const expected = "https://finpanel.example/api/v1/banking/callback";
  const shown = await screen.findByText(expected);
  // A break opportunity after each path "/" (not inside "//"), so a phone breaks between
  // segments rather than mid-word; none of it reaches the copied value.
  expect(shown.querySelectorAll("wbr")).toHaveLength(5);
  expect(shown.textContent).toBe(expected);

  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(screen.getByRole("button", { name: "Copy callback URL" }));
  expect(writeText).toHaveBeenCalledWith(expected);
});
