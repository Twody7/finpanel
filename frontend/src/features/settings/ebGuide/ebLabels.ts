/**
 * Enable Banking's own on-screen labels, verbatim and untranslated: the guide quotes them so
 * people can find them on Enable Banking's site, whatever language finpanel is in. They reach
 * the copy as `{{name}}` placeholders (see `ebVars`).
 *
 * When Enable Banking renames something, change it here, then retake the screenshots whose
 * manifest entries (`steps.ts`) list that label.
 */
export const EB_LABELS = {
  apiApplications: "API applications",
  addNew: "Add a new application",
  envHeading: "1. Choose your application's environment.",
  envProduction: "Production",
  envSandbox: "Sandbox",
  outside: "Generate outside the browser and import public certificate",
  detailsHeading: "3. Fill out information about your application.",
  fieldName: "Application name",
  fieldRedirect: "Allowed redirect URLs (one per line)",
  fieldDescription: "Application description",
  fieldEmail: "Email for data protection matters",
  fieldPrivacy: "Privacy URL of the application",
  fieldTerms: "Terms URL of the application",
  certBox: "Put your newly generated public certificate here",
  register: "Register",
  active: "Active",
  linkAccounts: "Link accounts",
  unrestrict: "Request unrestriction",
  linked: "Linked accounts",
  edit: "Edit",
} as const;

export type EbLabel = keyof typeof EB_LABELS;

/** Enable Banking's control panel, where applications are registered. */
export const EB_URL = "https://enablebanking.com/cp/applications";
