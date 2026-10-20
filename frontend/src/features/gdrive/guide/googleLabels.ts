/**
 * Google Cloud's own on-screen labels, verbatim and untranslated: the guide quotes them so
 * people can find them on Google's pages, whatever language finpanel is in. They reach the
 * copy as `{{name}}` placeholders, and nowhere else: change one here and the panel and
 * `docs/guides/google-drive.md` (after `make gen-docs`) both follow.
 *
 * Every label below was read off Google's live pages in the month `LABELS_CHECKED_ON` says,
 * except `advanced` and `goToApp` (see their comment). When Google renames one: correct it
 * here, set `LABELS_CHECKED_ON`, and retake the screenshots whose `steps.ts` entries list it.
 */
export const GOOGLE_LABELS = {
  // The picker reads the current project's name once one exists.
  selectProject: "Select a project",
  newProject: "New project",
  projectName: "Project name",
  create: "Create",
  enable: "Enable",
  authPlatform: "Google Auth Platform",
  getStarted: "Get started",
  // Get started's wizard: App Information, Audience, Contact Information, Finish.
  appName: "App name",
  supportEmail: "User support email",
  external: "External",
  next: "Next",
  // Finish's button, after the user data policy; also the consent's, in place of Allow.
  continue: "Continue",
  dataAccess: "Data Access",
  addScopes: "Add or remove scopes",
  // The scope panel's confirm button; Data Access then has a Save at the bottom.
  update: "Update",
  save: "Save",
  nonSensitive: "Your non-sensitive scopes",
  // Branding: Publish app stays greyed out until its App domain links are filled.
  branding: "Branding",
  appLogo: "App logo",
  appDomain: "App domain",
  homePage: "Application home page",
  privacyLink: "Application privacy policy link",
  termsLink: "Application terms of service link",
  authorizedDomain: "Authorized domain",
  audience: "Audience",
  publishingStatus: "Publishing status",
  testing: "Testing",
  publishApp: "Publish app",
  // The "Push to production?" dialog's button.
  confirm: "Confirm",
  inProduction: "In production",
  clients: "Clients",
  createClient: "Create client",
  appType: "Application type",
  tvsClient: "TVs and Limited Input devices",
  name: "Name",
  aiAgent: "Use this client for an AI-powered agent",
  clientId: "Client ID",
  clientSecret: "Client secret",
  // The "OAuth client created" window, which shows the secret only until it is closed.
  downloadJson: "Download JSON",
  ok: "OK",
  allow: "Allow",
  // Not seen live: with only drive.file and the app in production, Google showed no
  // "unverified app" warning. Kept for the troubleshooting answer, from Google's docs.
  advanced: "Advanced",
  // Follows the app name ("finpanel", from the app step).
  goToApp: "Go to finpanel (unsafe)",
} as const;

export type GoogleLabel = keyof typeof GOOGLE_LABELS;

/**
 * When the labels above were last checked against Google's pages (YYYY-MM). The guide's
 * closing line dates them by it, with or without screenshots.
 */
export const LABELS_CHECKED_ON = "2026-10";

/**
 * The Google pages the steps open, each for the project selected at the top (each also takes
 * `?project=<id>`, which the guide can't know).
 */
export const GOOGLE_URLS = {
  console: "https://console.cloud.google.com/",
  driveApi:
    "https://console.cloud.google.com/apis/library/drive.googleapis.com",
  authPlatform: "https://console.cloud.google.com/auth/overview",
  dataAccess: "https://console.cloud.google.com/auth/scopes",
  branding: "https://console.cloud.google.com/auth/branding",
  clients: "https://console.cloud.google.com/auth/clients",
} as const;

/** The one scope finpanel asks for: only the files and folders it creates. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
