import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LogOut } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Card } from "@/shared/ui/Card";
import { AnimatedLogo } from "@/shared/ui/AnimatedLogo";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Stepper } from "@/shared/ui/Stepper";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";
import {
  failedToLoad,
  useSetupStatus,
  useSession,
  useLogout,
} from "@/features/auth/useSession";
import { GuidePanelHost } from "@/app/guide";
import { SessionUnavailable } from "@/app/SessionUnavailable";
import { useNavigateFn } from "@/app/navigate";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import {
  useHousehold,
  useSetSetupProgress,
  type SetupProgress,
} from "@/features/household/useHousehold";
import { EncryptionKeyStep } from "./steps/EncryptionKeyStep";
import { HouseholdStep } from "./steps/HouseholdStep";
import { PeopleStep } from "./steps/PeopleStep";
import { IntegrationsStep } from "./steps/IntegrationsStep";
import { CategoriesStep } from "./steps/CategoriesStep";
import { ReviewStep } from "./steps/ReviewStep";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { SetupRestore } from "./SetupRestore";
import { StartChoice, type StartOption } from "./StartChoice";

// The account step carries the password-strength dictionaries; only a first run needs them.
const AccountStep = lazy(() =>
  import("./steps/AccountStep").then((m) => ({ default: m.AccountStep })),
);

export type StepKey =
  | "account"
  | "encryption"
  | "household"
  | "people"
  | "integrations"
  | "categories"
  | "review";
export type StepState = "done" | "skipped" | "current" | "todo";

/** The steps whose outcome is stored on the household (account and review are implicit). */
const SAVED_STEPS = [
  "encryption",
  "household",
  "people",
  "integrations",
  "categories",
] as const;
type SavedStep = (typeof SAVED_STEPS)[number];
type Outcome = Partial<Record<StepKey, "done" | "skipped">>;
/** Steps that cannot be revisited once done. */
const FINAL_STEPS: StepKey[] = ["account", "encryption"];

const toSaved = (o: Outcome): SetupProgress =>
  Object.fromEntries(
    SAVED_STEPS.flatMap((s) => (o[s] ? [[s, o[s]]] : [])),
  ) as SetupProgress;

export function SetupWizard() {
  const { t } = useTranslation();
  const status = useSetupStatus();
  const session = useSession();
  const logout = useLogout();
  const navigate = useNavigateFn();

  // Freeze the mode on first load: after bootstrap succeeds, needs_bootstrap flips to false and
  // the step list must NOT change under the user's feet.
  const [mode, setMode] = useState<"bootstrap" | "normal" | null>(null);
  useEffect(() => {
    if (mode === null && status.data) {
      setMode(status.data.needs_bootstrap ? "bootstrap" : "normal");
    }
  }, [mode, status.data]);

  // The step list never changes: on an instance whose account already exists, the Password
  // step is simply shown as completed and the wizard opens on Household, so numbering stays
  // stable across refreshes.
  const steps = useMemo<StepKey[]>(
    () => [
      "account",
      "encryption",
      "household",
      "people",
      "integrations",
      "categories",
      "review",
    ],
    [],
  );

  const [index, setIndex] = useState(0);
  // Furthest step reached, so going back never hides the steps ahead of you.
  const [furthest, setFurthest] = useState(0);
  const goTo = (i: number) => {
    setIndex(i);
    setFurthest((f) => Math.max(f, i));
  };
  const [outcome, setOutcome] = useState<Outcome>({});
  const saveProgress = useSetSetupProgress();
  // A fresh install asks first: a new finpanel, or one restored from a backup. The option the
  // person came back from takes focus on the choice.
  const [start, setStart] = useState<"choose" | StartOption>("choose");
  const [returnedFrom, setReturnedFrom] = useState<StartOption>();
  const backToChoice = (from: StartOption) => {
    setReturnedFrom(from);
    setStart("choose");
  };
  // Neither the choice nor the restore is one of the wizard's steps: no stepper, no step count.
  const choosing = mode === "bootstrap" && index === 0 && start !== "new";

  // On an instance that already has its account, pick up where the user left off: the
  // per-step outcome is stored on the household, and the wizard opens on the first step
  // without one (or on Review when every step has one).
  // Read only once 2FA is on: the server refuses a session without it everything else.
  const household = useHousehold(session.data?.user.totp_enabled === true);
  // The first account sets up 2FA on the Account step before anything else. A session still
  // without it (a reload before 2FA was confirmed) reopens that step, which stays up until its
  // Continue even once 2FA is on: the recovery codes must stay until they are saved. Held from
  // the first read, so the step list never jumps under the person.
  const [accountOpen, setAccountOpen] = useState(false);
  const [restored, setRestored] = useState(false);
  if (
    mode === "normal" &&
    !restored &&
    !accountOpen &&
    session.data &&
    !session.data.user.totp_enabled
  )
    setAccountOpen(true);
  // After `reset-account` the instance needs bootstrapping again but every other setting
  // survived. Without this the wizard would replay every step on top of a configured
  // household, and say nothing about the data still being there.
  const [reusedExisting, setReusedExisting] = useState(false);
  useEffect(() => {
    if (restored || accountOpen || !household.data) return;
    const alreadySetUp = household.data.setup_completed;
    if (mode !== "normal" && !alreadySetUp) return;
    const saved: Outcome = household.data.setup_progress ?? {};
    setOutcome({ ...saved, account: "done" });
    const firstOpen = SAVED_STEPS.findIndex((s: SavedStep) => !saved[s]);
    const target =
      mode !== "normal" || firstOpen === -1
        ? steps.length - 1
        : steps.indexOf(SAVED_STEPS[firstOpen]!);
    setIndex(target);
    setFurthest(target);
    setRestored(true);
    if (mode !== "normal") setReusedExisting(true);
  }, [mode, restored, accountOpen, household.data, steps]);

  // A normal (already-bootstrapped) instance requires a session to run the rest of the wizard;
  // redirect to /login rather than rendering steps the visitor can't complete.
  useEffect(() => {
    if (mode === "normal" && !session.isPending && session.data === null) {
      navigate({ to: "/login" });
    }
  }, [mode, session.isPending, session.data, navigate]);

  // What the wizard needs before its first step couldn't be read: say why, never a blank page.
  const blocker = failedToLoad(status)
    ? status
    : mode !== "normal"
      ? null
      : failedToLoad(session)
        ? session
        : failedToLoad(household)
          ? household
          : null;
  // While the page saying why is up it owns the tab's title; the wizard takes it back after.
  useDocumentTitle(
    blocker
      ? undefined
      : t(
          choosing && start === "restore"
            ? "setup.restore.title"
            : "setup.documentTitle",
        ),
  );
  if (blocker)
    return (
      <SessionUnavailable
        error={blocker.error}
        retrying={blocker.isFetching}
        onRetry={() => void blocker.refetch()}
      />
    );
  if (mode === null || (mode === "normal" && session.isPending)) return null;
  if (
    mode === "normal" &&
    (session.data === null || (!restored && !accountOpen))
  )
    return null;

  const current = steps[Math.min(index, steps.length - 1)]!;
  const commit = (next: Outcome, nextIndex: number) => {
    setOutcome(next);
    goTo(nextIndex);
    saveProgress.mutate(toSaved(next));
  };
  const advance = (result: "done" | "skipped") =>
    commit({ ...outcome, [current]: result }, index + 1);
  /** Skip the rest and review: every step left without an outcome is skipped. `doneHere`
   *  when the current step already did its work (People, once someone else can sign in). */
  const finishLater = (doneHere = false) => {
    const next = { ...outcome };
    if (doneHere) next[current] = "done";
    steps.slice(index, -1).forEach((s) => {
      next[s] ??= "skipped";
    });
    commit(next, steps.length - 1);
  };
  const stepperItems = steps.map((s) => ({
    key: s,
    label: t(`setup.steps.${s}`),
    state: (s === current ? "current" : (outcome[s] ?? "todo")) as StepState,
    // Any step already reached can be revisited, except the two that cannot be redone: the
    // account, and the encryption key, which is shown only once.
    selectable:
      !FINAL_STEPS.includes(s) && s !== current && steps.indexOf(s) <= furthest,
  }));
  // No Back on Household: the steps before it (account, encryption key) cannot be redone.
  const onBack = index > 2 ? () => goTo(index - 1) : undefined;
  const common = {
    onDone: () => advance("done"),
    onSkip: () => advance("skipped"),
    onFinishLater: () => finishLater(),
    onBack,
  };

  return (
    // The guide panel docks as this row's last child from 1024px, beside the header too: a
    // full-height panel under the tall header would start with its footer off screen.
    <div className="flex min-h-screen bg-background">
      <div className="min-w-0 flex-1">
        {/* The wizard renders outside Layout, so it carries its own way out and its own
          theme toggle: stopping halfway used to leave closing the tab as the only exit. */}
        <header className="border-b border-border bg-surface">
          <div className="mx-auto flex min-h-16 max-w-content items-center py-3 justify-between gap-3 px-4 md:px-6">
            {/* The artwork carries its own clear space, so it sits nearly flush. On a phone it
              shares 343px (375 minus px-4) with the gap, the theme toggle (~76px) and the
              icon-only logout (32px): at most ~215px wide, so 64px tall (200px wide) from
              375px, and 48px below it (a 320px phone). */}
            <AnimatedLogo className="h-12 min-[375px]:h-16 sm:h-28 lg:h-36 3xl:h-44" />
            <div className="flex items-center gap-2">
              <ThemeToggle compact />
              {session.data && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="max-sm:w-8 max-sm:px-0"
                  icon={<LogOut aria-hidden="true" className="h-4 w-4" />}
                  title={t("nav.logout")}
                  onClick={() => logout.mutate()}
                >
                  {/* Icon only on a phone, where the logo and theme control fill the bar; the
                    hidden text still names the button. */}
                  <span className="sr-only sm:not-sr-only">
                    {t("nav.logout")}
                  </span>
                </Button>
              )}
            </div>
          </div>
        </header>
        {/* `#content`, focusable as Layout's is: where focus goes when the guide closes
            and the button that opened it is gone. */}
        <main
          id="content"
          tabIndex={-1}
          className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8 outline-none md:py-10"
        >
          <PageHeader
            title={t("setup.title")}
            // Carries the progress on its own below sm, where the stepper is hidden.
            description={
              choosing
                ? t("setup.start.description")
                : t("common.stepOf", {
                    current: index + 1,
                    total: steps.length,
                    step: t(`setup.steps.${current}`),
                  })
            }
          />
          {reusedExisting && (
            <Alert tone="info" role="status">
              {t("setup.accountReset")}
            </Alert>
          )}
          {!choosing && (
            <Stepper
              steps={stepperItems}
              label={t("setup.progress")}
              onSelect={(key) => goTo(steps.indexOf(key as StepKey))}
            />
          )}
          <Card as="section" padded={false} className="p-4 sm:p-8">
            {choosing && start === "choose" && (
              <StartChoice
                returnedFrom={returnedFrom}
                onChoose={(option) => setStart(option)}
              />
            )}
            {choosing && start === "restore" && (
              <SetupRestore onBack={() => backToChoice("restore")} />
            )}
            {!choosing && current === "account" && (
              <Suspense fallback={<TableSkeleton rows={4} />}>
                <AccountStep
                  // Reopened: Continue lets the wizard pick up where setup left off.
                  onDone={
                    accountOpen
                      ? () => setAccountOpen(false)
                      : () => advance("done")
                  }
                  createdAs={
                    accountOpen ? session.data?.user.username : undefined
                  }
                  // Only a fresh install came from the choice.
                  onBack={
                    mode === "bootstrap" ? () => backToChoice("new") : undefined
                  }
                />
              </Suspense>
            )}
            {current === "encryption" && (
              <EncryptionKeyStep onDone={() => advance("done")} />
            )}
            {current === "household" && <HouseholdStep {...common} />}
            {current === "people" && (
              <PeopleStep {...common} onFinishLater={finishLater} />
            )}
            {current === "integrations" && <IntegrationsStep {...common} />}
            {current === "categories" && <CategoriesStep {...common} />}
            {current === "review" && (
              <ReviewStep
                steps={steps.filter((s) => s !== "review")}
                outcome={outcome}
                // Neither can be redone: the account exists, and the key was shown once.
                locked={FINAL_STEPS}
                onEdit={(s) => goTo(steps.indexOf(s))}
                onBack={onBack}
              />
            )}
          </Card>
        </main>
      </div>
      {/* The guide belongs to the Integrations step, which hosts the Enable Banking card:
          moving to another step closes it, as leaving Admin → Integrations does. */}
      <GuidePanelHost allowed={current === "integrations"} />
    </div>
  );
}
