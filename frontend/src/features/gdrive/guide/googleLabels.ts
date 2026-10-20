/**
 * Google Cloud's own on-screen labels, verbatim and untranslated: the guide quotes them so
 * people can find them on Google's pages, whatever language finpanel is in. They reach the
 * copy as `{{name}}` placeholders, and nowhere else: change one here and the panel and
 * `docs/guides/google-drive.md` (after `make gen-docs`) both follow.
 *
 * VERIFY LIVE: each label marked `// VERIFY` was written from Google's documentation, not
 * read off the live pages. Task 13 of the plan checks every one against Google's pages,
 * corrects any that differ, removes the marker, and sets `LABELS_CHECKED_ON`. A renamed
 * label also means retaking the screenshots whose `steps.ts` entries list it.
 */
export const GOOGLE_LABELS = {
  // The picker reads the current project's name once one exists. VERIFY
  selectProject: "Select a project",
  newProject: "New project",
  projectName: "Project name",
  create: "Create",
  enable: "Enable",
  authPlatform: "Google Auth Platform",
  getStarted: "Get started",
  appName: "App name", // VERIFY
  supportEmail: "User support email", // VERIFY
  external: "External",
  // Or "Data access"? VERIFY
  dataAccess: "Data Access",
  addScopes: "Add or remove scopes",
  // The scope panel's confirm button. VERIFY
  update: "Update",
  // Data Access needs a Save after Update. VERIFY
  save: "Save",
  nonSensitive: "Your non-sensitive scopes", // VERIFY
  audience: "Audience",
  publishingStatus: "Publishing status", // VERIFY
  testing: "Testing",
  publishApp: "Publish app",
  // The "Push to production?" dialog's button. VERIFY
  confirm: "Confirm",
  inProduction: "In production",
  clients: "Clients",
  // The Overview page also offers "Create OAuth client". VERIFY
  createClient: "Create client",
  appType: "Application type",
  // The exact casing. VERIFY
  tvsClient: "TVs and Limited Input devices",
  name: "Name",
  clientId: "Client ID",
  clientSecret: "Client secret",
  // A consent for a single scope may say "Continue". VERIFY
  allow: "Allow",
  advanced: "Advanced", // VERIFY
  // Follows the app name ("finpanel", from the app step). VERIFY
  goToApp: "Go to finpanel (unsafe)",
} as const;

export type GoogleLabel = keyof typeof GOOGLE_LABELS;

/**
 * When the labels above were last checked against Google's pages (YYYY-MM). The guide's
 * closing line dates them by it, with or without screenshots.
 */
export const LABELS_CHECKED_ON = "2026-10";

/** The Google pages the steps open, each for the project selected at the top. VERIFY */
export const GOOGLE_URLS = {
  console: "https://console.cloud.google.com/",
  driveApi:
    "https://console.cloud.google.com/apis/library/drive.googleapis.com",
  authPlatform: "https://console.cloud.google.com/auth/overview",
  dataAccess: "https://console.cloud.google.com/auth/scopes",
  audience: "https://console.cloud.google.com/auth/audience",
  clients: "https://console.cloud.google.com/auth/clients",
} as const;

/** The one scope finpanel asks for: only the files and folders it creates. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
