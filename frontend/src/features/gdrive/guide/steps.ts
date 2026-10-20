import { GOOGLE_URLS, type GoogleLabel } from "./googleLabels";

/**
 * The Google Drive setup guide's manifest: its steps, how many "do" lines each has, the page
 * each opens, and its screenshots. The panel renders from it, and the docs generator reads it.
 * One Google page per step.
 */
export type DriveStepId =
  | "project"
  | "api"
  | "app"
  | "access"
  | "publish"
  | "client"
  | "paste"
  | "connect";

export type DriveShot = {
  /** Under `public/guide/google-drive/`, named `gd-NN-<what>.webp`. */
  file: string;
  /** Intrinsic size; the real image's once captured (the manifest test reads the file). */
  width: number;
  height: number;
  /**
   * When it was taken (YYYY-MM), or null while it isn't: the panel then shows a placeholder
   * without asking for the file, and the doc a placeholder line.
   */
  capturedOn: string | null;
  /** The Google labels it shows: rename one in `googleLabels.ts`, retake these. */
  labels: GoogleLabel[];
};

export type DriveStepDef = {
  id: DriveStepId;
  /** How many `do<n>` lines the step has. */
  doCount: number;
  /** The Google page the step opens in a new tab (its link reads `steps.<id>.open`). */
  url?: string;
  /** Has a `why` paragraph, before its do lines. */
  why?: true;
  /** Has the button to the card's Client ID field under its do lines (`steps.<id>.goToField`). */
  goToField?: true;
  /** Has an `after` paragraph, under its Done when. */
  after?: true;
  shots: DriveShot[];
};

/**
 * A screenshot. To retake one, replace the WebP in `public/guide/google-drive/` (redacted, at
 * most 250 KB) and pass its real size and month, e.g.
 * `shot("gd-01-new-project.webp", [...], { width: 1280, height: 720, capturedOn: "2026-11" })`.
 */
const shot = (
  file: string,
  labels: GoogleLabel[],
  captured: Partial<Pick<DriveShot, "width" | "height" | "capturedOn">> = {},
): DriveShot => ({
  file,
  width: 1600,
  height: 1000,
  capturedOn: null,
  labels,
  ...captured,
});

/** The month the screenshots below were taken. */
const OCT_2026 = "2026-10";

export const DRIVE_STEPS: DriveStepDef[] = [
  {
    id: "project",
    doCount: 4,
    url: GOOGLE_URLS.console,
    why: true,
    shots: [
      shot("gd-01-new-project.webp", ["selectProject", "newProject"], {
        width: 1568,
        height: 559,
        capturedOn: OCT_2026,
      }),
    ],
  },
  {
    id: "api",
    doCount: 2,
    url: GOOGLE_URLS.driveApi,
    why: true,
    shots: [
      shot("gd-02-enable-drive-api.webp", ["enable"], {
        width: 1568,
        height: 340,
        capturedOn: OCT_2026,
      }),
    ],
  },
  {
    id: "app",
    doCount: 5,
    url: GOOGLE_URLS.authPlatform,
    why: true,
    // The wizard at its Audience part: App Information done above, Contact Information below.
    shots: [
      shot("gd-03-get-started.webp", ["audience", "external", "next"], {
        width: 1400,
        height: 847,
        capturedOn: OCT_2026,
      }),
    ],
  },
  {
    id: "access",
    doCount: 3,
    url: GOOGLE_URLS.dataAccess,
    why: true,
    // The panel "Add or remove scopes" opens.
    shots: [
      shot("gd-04-scope-drive-file.webp", ["update"], {
        width: 1176,
        height: 1019,
        capturedOn: OCT_2026,
      }),
    ],
  },
  {
    id: "publish",
    // Opens Branding, whose links Publish app waits for; Audience is the last do line.
    doCount: 4,
    url: GOOGLE_URLS.branding,
    why: true,
    // Taken before publishing: status Testing, with Publish app outlined.
    shots: [
      shot(
        "gd-05-publish-app.webp",
        ["branding", "audience", "publishingStatus", "testing", "publishApp"],
        { width: 1568, height: 598, capturedOn: OCT_2026 },
      ),
    ],
  },
  {
    id: "client",
    doCount: 3,
    url: GOOGLE_URLS.clients,
    why: true,
    shots: [
      shot(
        "gd-06-client-type.webp",
        ["createClient", "appType", "tvsClient", "name", "aiAgent", "create"],
        { width: 1568, height: 706, capturedOn: OCT_2026 },
      ),
      // The ID and secret in the picture are example values.
      shot(
        "gd-07-client-created.webp",
        ["clientId", "clientSecret", "downloadJson", "ok"],
        { width: 986, height: 1204, capturedOn: OCT_2026 },
      ),
    ],
  },
  { id: "paste", doCount: 2, goToField: true, shots: [] },
  { id: "connect", doCount: 3, why: true, after: true, shots: [] },
];

/** "If something goes wrong": its questions, in order (`troubleshoot.<id>.q` and `.a`). */
export const DRIVE_TROUBLESHOOT = [
  "weekly",
  "rejected",
  "unverified",
  "apiOff",
  "lostSecret",
] as const;

/** Where the screenshots are served from (`public/`); the docs read the same files. */
export const DRIVE_SHOTS_BASE = "/guide/google-drive/";

export const ALL_DRIVE_SHOTS: DriveShot[] = DRIVE_STEPS.flatMap((s) => s.shots);

/** The i18n key of a screenshot's alt text. */
export const driveAltKey = (s: Pick<DriveShot, "file">) =>
  `gdrive.guide.alt.${s.file.replace(/\.webp$/, "")}`;

export const isDriveStepId = (v: unknown): v is DriveStepId =>
  typeof v === "string" && DRIVE_STEPS.some((s) => s.id === v);
