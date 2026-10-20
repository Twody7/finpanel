import type { EbLabel } from "./ebLabels";

/**
 * The Enable Banking setup guide's manifest: the single source for its step ids, which
 * environment each applies to, how each counts as done, and its screenshots. The panel
 * renders from it; the docs generator reads it too.
 */

export type Env = "production" | "sandbox";

export type StepId =
  | "choose"
  | "policies"
  | "start"
  | "key"
  | "details"
  | "certificate"
  | "appId"
  | "link"
  | "connect";

/** Not a numbered step: the "If something goes wrong" section under the steps. */
export const TROUBLESHOOT = "troubleshoot";
/** Not a numbered step either: the "Enable Banking is set up" panel after the last one. */
export const FINISHED = "finished";

/**
 * How a step counts as done:
 * - `derived`: finpanel sees the result (server truth, always wins);
 * - `manual`: only Enable Banking sees it, so the person ticks it;
 * - `certificate`: finpanel's half is derived (a certificate exists), the Enable Banking
 *   half is ticked, for that certificate.
 */
export type DoneRule = "derived" | "manual" | "certificate";

export type Shot = {
  /** Under `public/guide/enable-banking/`. */
  file: string;
  /** Intrinsic size, so the image reserves its space before it loads. */
  width: number;
  height: number;
  /** When it was taken (YYYY-MM); the panel's footnote shows the month. */
  capturedOn: string;
  /** The Enable Banking labels it shows: rename one in `ebLabels.ts`, retake these. */
  labels: EbLabel[];
  /** Omitted: shown in both environments. */
  only?: Env;
};

export type StepDef = {
  id: StepId;
  /** Omitted: the step applies to both environments. */
  only?: Env;
  done: DoneRule;
  shots: Shot[];
};

const CAPTURED_ON = "2026-10";
const shot = (
  file: string,
  labels: EbLabel[],
  extra: Partial<Shot> = {},
): Shot => ({
  file,
  width: 1600,
  height: 1000,
  capturedOn: CAPTURED_ON,
  labels,
  ...extra,
});

export const STEPS: StepDef[] = [
  { id: "choose", done: "derived", shots: [] },
  { id: "policies", only: "production", done: "manual", shots: [] },
  {
    id: "start",
    done: "manual",
    shots: [
      shot("eb-01-api-applications.webp", ["apiApplications", "addNew"], {
        width: 1568,
        height: 357,
      }),
      shot("eb-02-environment.webp", ["envHeading", "envProduction"], {
        width: 1028,
        height: 188,
        only: "production",
      }),
      shot("eb-02s-environment-sandbox.webp", ["envHeading", "envSandbox"], {
        width: 735,
        height: 159,
        only: "sandbox",
      }),
    ],
  },
  {
    id: "key",
    done: "manual",
    shots: [
      shot("eb-03-key-option.webp", ["outside"], { width: 1126, height: 286 }),
    ],
  },
  {
    id: "details",
    done: "manual",
    shots: [
      shot(
        "eb-04-details.webp",
        [
          "detailsHeading",
          "fieldName",
          "fieldRedirect",
          "fieldDescription",
          "fieldEmail",
          "fieldPrivacy",
          "fieldTerms",
        ],
        { width: 1162, height: 846, only: "production" },
      ),
      shot(
        "eb-04s-details-sandbox.webp",
        ["detailsHeading", "fieldName", "fieldRedirect"],
        { width: 1162, height: 830, only: "sandbox" },
      ),
    ],
  },
  {
    id: "certificate",
    done: "certificate",
    shots: [
      shot(
        "eb-05-certificate-register.webp",
        ["envProduction", "certBox", "register"],
        { width: 1296, height: 924, only: "production" },
      ),
      shot(
        "eb-05s-certificate-register-sandbox.webp",
        ["envSandbox", "certBox", "register"],
        { width: 1109, height: 795, only: "sandbox" },
      ),
    ],
  },
  {
    id: "appId",
    done: "derived",
    shots: [
      shot("eb-06-new-card.webp", ["active"], {
        width: 863,
        height: 517,
        only: "production",
      }),
      shot("eb-06s-new-card-sandbox.webp", ["active"], {
        width: 1086,
        height: 526,
        only: "sandbox",
      }),
    ],
  },
  {
    id: "link",
    only: "production",
    done: "manual",
    shots: [
      shot("eb-07-card-restricted.webp", ["linkAccounts", "unrestrict"], {
        width: 1104,
        height: 930,
      }),
      shot("eb-08-link-choose-bank.webp", [], { width: 880, height: 296 }),
      shot("eb-09-linked-accounts.webp", ["linked"], {
        width: 1087,
        height: 1120,
      }),
    ],
  },
  {
    id: "connect",
    done: "derived",
    shots: [
      // finpanel's own: `make screenshots` (frontend/e2e/shots/guide.spec.ts) takes it.
      shot("app-accounts-connect.webp", [], { width: 1056, height: 520 }),
    ],
  },
];

/** The troubleshooting section's own screenshot. */
export const TROUBLESHOOT_SHOTS: Shot[] = [
  shot("eb-10-card-menu-edit.webp", ["edit"], { width: 1086, height: 526 }),
];

/** Where the screenshots are served from (`public/`), and the docs read them too. */
export const SHOTS_BASE = "/guide/enable-banking/";

/** finpanel's published docs, for reading the guide on another device. */
export const DOCS_BASE =
  "https://github.com/Twody7/finpanel/blob/main/docs/guides/";

/** The steps of one environment, in order: their position is the number people see. */
export const stepsFor = (env: Env): StepDef[] =>
  STEPS.filter((s) => !s.only || s.only === env);

/** A step's number in that environment (1-based), or null when it isn't one of its steps. */
export function stepNumber(env: Env, id: string): number | null {
  const i = stepsFor(env).findIndex((s) => s.id === id);
  return i < 0 ? null : i + 1;
}

export const isStepId = (v: unknown): v is StepId =>
  typeof v === "string" && STEPS.some((s) => s.id === v);

/** The screenshots a step shows in that environment. */
export const shotsFor = (step: StepDef, env: Env): Shot[] =>
  step.shots.filter((s) => !s.only || s.only === env);

/** The i18n key of a screenshot's alt text. */
export const altKey = (s: Pick<Shot, "file">) =>
  `settings.ebGuide.alt.${s.file.replace(/\.webp$/, "")}`;

/** Every screenshot the guide shows, for the manifest checks. */
export const ALL_SHOTS: Shot[] = [
  ...STEPS.flatMap((s) => s.shots),
  ...TROUBLESHOOT_SHOTS,
];
