import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LoginPage } from "./LoginPage";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

test("shows error on bad credentials and TOTP step when required", async () => {
  server.use(
    http.post("/api/v1/auth/login", async ({ request }) => {
      const body = (await request.json()) as { password: string };
      return body.password === "bad"
        ? problem(401, "unauthorized", "Invalid username or password")
        : HttpResponse.json({ status: "totp_required" });
    }),
  );
  render(
    <TestProviders>
      <LoginPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/username/i), "dave");
  await user.type(screen.getByLabelText(/^password/i), "bad");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(
    await screen.findByText(/invalid username or password/i),
  ).toBeInTheDocument();
  await user.clear(screen.getByLabelText(/^password/i));
  await user.type(screen.getByLabelText(/^password/i), "good");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
  expect(
    await screen.findByLabelText(/authentication code/i),
  ).toBeInTheDocument();
});
