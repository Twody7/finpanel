import en from "@/shared/i18n/en.json";
import { EB_LABELS, EB_URL } from "@/features/settings/ebGuide/ebLabels";
import {
  ALL_SHOTS,
  altKey,
  shotsFor,
  STEPS,
  stepsFor,
  TROUBLESHOOT_SHOTS,
  type Env,
} from "@/features/settings/ebGuide/steps";
import {
  ALL_DRIVE_SHOTS,
  DRIVE_STEPS,
  driveAltKey,
} from "@/features/gdrive/guide/steps";
import {
  GOOGLE_LABELS,
  LABELS_CHECKED_ON,
} from "@/features/gdrive/guide/googleLabels";
import {
  fill,
  htmlText,
  LEGAL_PAGES,
  markdownText,
  renderDocs,
} from "./render";

const everyShot = () => true;
const docs = renderDocs(everyShot);
const guide = docs["docs/guides/enable-banking.md"]!;

/** An i18n string by dotted key. */
const at = (key: string): string =>
  key
    .split(".")
    .reduce<unknown>(
      (node, k) => (node as Record<string, unknown>)[k],
      en,
    ) as string;

describe("fill", () => {
  test("fills each placeholder and fails loudly on one it has no value for", () => {
    expect(fill("Step {{n}} of {{total}}", { n: 2, total: 9 })).toBe(
      "Step 2 of 9",
    );
    expect(() => fill("Click {{nope}}", {})).toThrow(/nope/);
  });
});

describe("escaping the app's copy", () => {
  test("HTML: markup in a text is shown as text", () => {
    expect(htmlText('<a href="x">Tom & Jerry</a>')).toBe(
      '&lt;a href="x"&gt;Tom &amp; Jerry&lt;/a&gt;',
    );
  });

  test("Markdown: emphasis, code, links and HTML in a text are shown as text", () => {
    expect(markdownText("*a* _b_ `c` <d> [e](f) \\ g")).toBe(
      "\\*a\\* \\_b\\_ \\`c\\` \\<d\\> \\[e\\](f) \\\\ g",
    );
    // Plain copy, as en.json holds today, is left as it is.
    expect(markdownText('Click "Save", then test again.')).toBe(
      'Click "Save", then test again.',
    );
  });

  test("the legal Markdown escapes its text", () => {
    expect(markdownText("finpanel's 2 * 3 <b>")).toBe(
      "finpanel's 2 \\* 3 \\<b\\>",
    );
  });
});

/** One environment's walkthrough: from its anchor to the next walkthrough or the closing part. */
function section(env: Env): string {
  const start = guide.indexOf(`<a id="${env}"></a>`);
  const ends = [
    `<a id="${env === "sandbox" ? "production" : "sandbox"}"></a>`,
    `## ${at("settings.ebGuide.finished.title")}`,
  ]
    .map((marker) => guide.indexOf(marker, start))
    .filter((i) => i > start);
  return guide.slice(start, Math.min(...ends));
}

describe("the Enable Banking guide", () => {
  const production = section("production");
  const sandbox = section("sandbox");

  test("walks through test banks first, then real banks", () => {
    const at_ = (env: Env) =>
      guide.indexOf(`## ${at(`settings.ebGuide.env.${env}`)}`);
    expect(at_("sandbox")).toBeGreaterThan(0);
    expect(at_("sandbox")).toBeLessThan(at_("production"));
    // The list of choices at the top follows the same order.
    expect(guide.indexOf("](#sandbox)")).toBeGreaterThan(0);
    expect(guide.indexOf("](#sandbox)")).toBeLessThan(
      guide.indexOf("](#production)"),
    );
  });

  test("each walkthrough shows only its own environment's screenshots", () => {
    const shown = (text: string) =>
      [...text.matchAll(/enable-banking\/([\w-]+\.webp)\)/g)].map((m) => m[1]);
    for (const env of ["sandbox", "production"] as const) {
      const own = [
        ...stepsFor(env).flatMap((s) => shotsFor(s, env)),
        ...TROUBLESHOOT_SHOTS,
      ].map((s) => s.file);
      expect(shown(section(env)).sort(), env).toEqual([...new Set(own)].sort());
    }
  });

  test("the first step's Done when doesn't point at an address only the app shows", () => {
    expect(guide).not.toContain("the address above");
    expect(production).toContain(
      "**Done when:** You've chosen real banks, and your finpanel's address starts with https://.",
    );
    expect(sandbox).toContain("**Done when:** You've chosen test banks.");
  });

  test("Enable Banking's control panel reads as a plain link to open", () => {
    expect(guide).toContain(
      `1. Open [Enable Banking's control panel](${EB_URL}) and sign in, or create an account.`,
    );
    expect(guide).not.toContain('**"[');
  });

  test("Sandbox's last step doesn't say the person signs in at the bank again", () => {
    expect(production).toContain(at("settings.ebGuide.steps.connect.do2"));
    expect(sandbox).not.toContain(at("settings.ebGuide.steps.connect.do2"));
    expect(sandbox).toContain(at("settings.ebGuide.steps.connect.do2sandbox"));
  });

  test("the policies' fallback reads as the exception", () => {
    expect(production).toContain(
      "finpanel already serves both pages at the addresses above, and Enable Banking has accepted links that open only on a private network when an application was registered with them. Only if it asks for links it can open,",
    );
  });

  test("opens with the generated header and says where to edit it", () => {
    expect(guide.split("\n")[0]).toBe(
      "<!-- Generated from the app's guide; edit `frontend/src/shared/i18n/en.json` / `steps.ts`. Run `make gen-docs` after a change; do not edit this file by hand. -->",
    );
  });

  test("covers both environments, every step in the app's order and numbering", () => {
    for (const env of ["production", "sandbox"] as const) {
      const steps = stepsFor(env);
      steps.forEach((s, i) => {
        const title = at(`settings.ebGuide.steps.${s.id}.title`);
        expect(guide).toContain(
          `### Step ${i + 1} of ${steps.length}: ${title}`,
        );
      });
    }
    expect(guide).toContain(`## ${at("settings.ebGuide.env.production")}`);
    expect(guide).toContain(`## ${at("settings.ebGuide.env.sandbox")}`);
  });

  test("leaves no placeholder unfilled and nothing ends in an ellipsis", () => {
    expect(guide).not.toMatch(/\{\{|\}\}/);
    expect(guide).not.toMatch(/(…|\.\.\.)\s*$/m);
  });

  test("quotes Enable Banking's labels in bold, as the app sets them apart", () => {
    expect(guide).toContain(`**"${EB_LABELS.outside}"**`);
    expect(guide).toContain(`**"${EB_LABELS.register}"**`);
  });

  test("the Sandbox section clicks Sandbox, the Production one Production", () => {
    expect(production).toContain(`**"${EB_LABELS.envProduction}"**`);
    expect(sandbox).toContain(`**"${EB_LABELS.envSandbox}"**`);
    expect(sandbox).not.toContain(at("settings.ebGuide.steps.link.title"));
  });

  test("shows every screenshot from the app's single copy, with the app's alt text", () => {
    for (const shot of ALL_SHOTS) {
      expect(guide).toContain(
        `![${at(altKey(shot))}](../../frontend/public/guide/enable-banking/${shot.file})`,
      );
    }
  });

  test("leaves out a screenshot that hasn't been taken yet", () => {
    const missing = ALL_SHOTS[0]!.file;
    // The caller is asked for paths under `frontend/public/guide/`.
    const without = renderDocs((path) => path !== `enable-banking/${missing}`)[
      "docs/guides/enable-banking.md"
    ]!;
    expect(without).not.toContain(missing);
    expect(without).toContain(ALL_SHOTS[1]!.file);
  });

  test("refers to other steps by their linked title, numbered for that environment", () => {
    // Production's details step points back to step 2 (the policies step).
    const policies = at("settings.ebGuide.steps.policies.title");
    expect(guide).toContain(
      `Your privacy policy link from step [2](#production-2).`,
    );
    expect(guide).toContain(
      `<a id="production-2"></a>\n### Step 2 of 9: ${policies}`,
    );
  });

  test("says what the app fills in at runtime in words, with example addresses", () => {
    expect(guide).toContain(
      "`https://finpanel.example.com/api/v1/banking/callback`",
    );
    expect(guide).toContain("`https://finpanel.example.com/legal/privacy`");
    expect(guide).toContain("(https.md)");
  });

  test("every step of the manifest has a heading", () => {
    for (const s of STEPS)
      expect(guide).toContain(at(`settings.ebGuide.steps.${s.id}.title`));
  });

  // Docked beside the card, the app needs no "where"; read on GitHub, the guide does.
  test("says where finpanel's own button and box are, in both walkthroughs", () => {
    for (const env of ["sandbox", "production"] as const) {
      const text = section(env);
      expect(text).toContain(
        '1. In finpanel (Admin → Integrations → Enable Banking), click **"Generate key pair"**.',
      );
      expect(text).toContain(
        '2. In finpanel (Admin → Integrations → Enable Banking), paste it into **"Application ID"**',
      );
    }
  });

  test("ends by pointing to the first month's set-up", () => {
    expect(guide).toContain(
      "Next: [Your first month](install.md#your-first-month)",
    );
  });
});

describe("the legal pages", () => {
  for (const page of LEGAL_PAGES) {
    const label = at(`settings.guide.enable_banking.policies.${page}.label`);
    const text = at(`settings.guide.enable_banking.policies.${page}.text`);
    const md = docs[`docs/legal/${page}.md`]!;
    const html = docs[`frontend/public/legal/${page}.html`]!;

    test(`${page}: the Markdown is the app's text under its label`, () => {
      expect(md).toMatch(/^<!-- Generated from the app's policy texts/);
      expect(md).toContain(`# ${label}\n\n${text}\n`);
    });

    test(`${page}: the page is the same text, plain HTML that the CSP allows`, () => {
      expect(html).toMatch(/^<!doctype html>\n<html lang="en">/);
      expect(html).toContain(`<title>${label} · finpanel</title>`);
      expect(html).toContain(`<h1>${label}</h1>`);
      expect(html).toContain(`<p>${text}</p>`);
      expect(html).toContain('<meta name="color-scheme" content="light dark">');
      // script-src and style-src are 'self': no scripts at all, no inline style, and the
      // stylesheet is a file beside the page. Nothing loads from anywhere else.
      expect(html).not.toMatch(/<script|<style|\sstyle=|\son\w+=/i);
      expect(html).toContain('<link rel="stylesheet" href="legal.css">');
      expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
    });
  }

  test("the stylesheet uses the system's own light and dark colours", () => {
    const css = docs["frontend/public/legal/legal.css"]!;
    expect(css).toContain("color-scheme: light dark");
    expect(css).toMatch(/background: Canvas;/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|url\(|@import/i);
  });

  test("the privacy policy names every service finpanel talks to, Kraken too", () => {
    const policy = docs["docs/legal/privacy.md"]!;
    for (const name of [
      "Enable Banking",
      "Google Drive",
      "Brave Search",
      "Yahoo Finance",
      "CoinGecko",
      "Alpha Vantage",
      "Financial Modeling Prep",
      "European Central Bank",
      "Kraken",
    ])
      expect(policy).toContain(name);
    // What Kraken gets and what CoinGecko gets from it (Ruling 115).
    expect(policy).toMatch(/asks Kraken for that account's balances/);
    expect(policy).toMatch(/sends CoinGecko the code of each coin held there/);
  });

  test("each page links to the other one", () => {
    expect(docs["frontend/public/legal/privacy.html"]).toContain(
      '<a href="terms">',
    );
    expect(docs["frontend/public/legal/terms.html"]).toContain(
      '<a href="privacy">',
    );
  });
});

describe("the Google Drive guide", () => {
  const drive = docs["docs/guides/google-drive.md"]!;
  const g = (key: string) => at(`gdrive.guide.${key}`);
  /** One step: from its anchor to the next step's, or to the troubleshooting. */
  const stepText = (n: number) => {
    const start = drive.indexOf(`<a id="step-${n}"></a>`);
    const next = drive.indexOf(`<a id="step-${n + 1}"></a>`);
    return drive.slice(
      start,
      next > 0 ? next : drive.indexOf(`## ${g("troubleshoot.title")}`),
    );
  };

  test("opens with the generated header, naming every file to edit", () => {
    expect(drive.split("\n")[0]).toBe(
      "<!-- Generated from the app's guide; edit `frontend/src/shared/i18n/en.json` (gdrive.guide) / `features/gdrive/guide/steps.ts` / `googleLabels.ts`. Run `make gen-docs` after a change; do not edit this file by hand. -->",
    );
    expect(drive).toContain(`# ${g("title")}\n\n${g("intro")}\n\n`);
    expect(drive).toContain(
      "finpanel shows this same guide under Admin → Integrations, beside the Google Drive card.",
    );
  });

  test("says where the Google Drive card is before finpanel's own steps", () => {
    expect(stepText(7)).toContain(
      "In finpanel, open Admin → Integrations: the Google Drive card is there.",
    );
  });

  test("lists the steps first, each linked to its section", () => {
    const toc = DRIVE_STEPS.map(
      (s, i) => `${i + 1}. [${g(`steps.${s.id}.title`)}](#step-${i + 1})`,
    ).join("\n");
    expect(drive).toContain(`**${g("stepList")}**\n\n${toc}\n\n`);
  });

  test("walks the eight steps in the app's order and numbering", () => {
    DRIVE_STEPS.forEach((s, i) => {
      expect(drive).toContain(
        `<a id="step-${i + 1}"></a>\n## Step ${i + 1} of 8: ${g(`steps.${s.id}.title`)}`,
      );
    });
  });

  test("a step reads link, why, Do this, Done when, then what comes after, as in the app", () => {
    const first = stepText(1);
    const order = [
      "[Open Google Cloud](https://console.cloud.google.com/)",
      g("steps.project.why"),
      `**${g("doThis")}**`,
      `**${g("doneWhen")}:**`,
    ].map((part) => first.indexOf(part));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const last = stepText(8);
    expect(last.indexOf(g("steps.connect.after"))).toBeGreaterThan(
      last.indexOf(`**${g("doneWhen")}:**`),
    );
    // finpanel's own steps open no Google page, and the app's button isn't in the doc.
    expect(stepText(7)).not.toContain("](https://");
    expect(drive).not.toContain(g("steps.paste.goToField"));
  });

  test("quotes Google's labels in bold, filled in from googleLabels.ts", () => {
    expect(drive).toContain(`**"${GOOGLE_LABELS.enable}"**`);
    expect(drive).toContain(`**"${GOOGLE_LABELS.tvsClient}"**`);
    expect(drive).toContain(
      `[Open ${GOOGLE_LABELS.authPlatform}](https://console.cloud.google.com/auth/overview)`,
    );
    expect(drive).not.toMatch(/\{\{|\}\}/);
    expect(drive).not.toMatch(/(…|\.\.\.)\s*$/m);
  });

  test("each screenshot shows once captured, and an uncaptured one is left out, as in Enable Banking's doc", () => {
    // `docs` was rendered with every file present: the manifest alone decides.
    for (const shot of ALL_DRIVE_SHOTS) {
      const image = `![${at(driveAltKey(shot))}](../../frontend/public/guide/google-drive/${shot.file})`;
      if (shot.capturedOn === null)
        expect(drive, shot.file).not.toContain(shot.file);
      else expect(drive, shot.file).toContain(image);
    }
    // The panel's "coming soon" strip is the app's alone: the doc makes no promise.
    expect(drive).not.toContain(g("shotMissing"));
  });

  // A shot still pending, captured here for the test only (none left: nothing to simulate).
  const pending = ALL_DRIVE_SHOTS.find((s) => s.capturedOn === null);
  test.skipIf(!pending)(
    "a shot shows from the app's single copy once captured and its file is there",
    () => {
      const shot = pending!;
      const was = shot.capturedOn;
      const asked: string[] = [];
      shot.capturedOn = "2026-11";
      try {
        const render = (present: boolean) =>
          renderDocs((path) => {
            asked.push(path);
            return present;
          })["docs/guides/google-drive.md"]!;
        const image = `![${at(driveAltKey(shot))}](../../frontend/public/guide/google-drive/${shot.file})`;
        expect(render(true)).toContain(image);
        expect(asked).toContain(`google-drive/${shot.file}`);
        // Captured but its file missing: left out, never a broken link.
        expect(render(false)).not.toContain(shot.file);
      } finally {
        shot.capturedOn = was;
      }
    },
  );

  test("ends with the troubleshooting and the month the labels were checked", () => {
    expect(drive).toContain(
      `## ${g("troubleshoot.title")}\n\n### ${g("troubleshoot.weekly.q")}\n\n`,
    );
    for (const q of ["rejected", "apiOff", "lostSecret"])
      expect(drive).toContain(`### ${g(`troubleshoot.${q}.q`)}`);
    const month = new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${LABELS_CHECKED_ON}-01T12:00:00Z`));
    expect(drive.trimEnd().split("\n").at(-1)).toBe(
      `*Checked against Google's pages in ${month}. If a page looks different, look for the words in quotes.*`,
    );
  });
});
