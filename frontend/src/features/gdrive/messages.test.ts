import i18n from "@/shared/i18n";
import {
  connectionProblem,
  driveProblemKey,
  fixedInIntegrations,
  gdriveProbeText,
} from "./messages";

const t = i18n.t.bind(i18n);

test("a turned-off Drive API says to turn it on, at the guide's step 2", () => {
  const text = gdriveProbeText(t, {
    status: "failed",
    detail: "server words",
    reason: "api_disabled",
  });
  expect(text).toBe(
    "The Google Drive API is off in your Google Cloud project. Turn it on (step 2 of the setup guide, Turn on the Google Drive API), then test again.",
  );
  expect(t(driveProblemKey("api_disabled"))).toMatch(
    /^The Google Drive API is off in your Google Cloud project\. Turn it on \(step 2 of the setup guide, Turn on the Google Drive API\)/,
  );
});

test("a turned-off Drive API is the connection's: fixed in Integrations, and Not working", () => {
  expect(fixedInIntegrations("api_disabled")).toBe(true);
  expect(connectionProblem("api_disabled")).toBe("api_disabled");
});

test("a refusal with no words of its own reads the server's sentence", () => {
  expect(
    gdriveProbeText(t, {
      status: "failed",
      detail: "Google Drive refused finpanel's request.",
      reason: "refused",
    }),
  ).toMatch(/Google Drive refused finpanel's request\./);
});
