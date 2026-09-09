import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Stepper } from "@/shared/ui/Stepper";
import { useSetupStatus, useSession } from "@/features/auth/useSession";
import { useNavigateFn } from "@/app/navigate";
import { AccountStep } from "./steps/AccountStep";
import { HouseholdStep } from "./steps/HouseholdStep";
import { IntegrationsStep } from "./steps/IntegrationsStep";
import { CategoriesStep } from "./steps/CategoriesStep";
import { ReviewStep } from "./steps/ReviewStep";

export type StepKey =
  "account" | "household" | "integrations" | "categories" | "review";
export type StepState = "done" | "skipped" | "current" | "todo";

export function SetupWizard() {
  const { t } = useTranslation();
  const status = useSetupStatus();
  const session = useSession();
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
    () => ["account", "household", "integrations", "categories", "review"],
    [],
  );

  const [index, setIndex] = useState(0);
  const [outcome, setOutcome] = useState<
    Partial<Record<StepKey, "done" | "skipped">>
  >({});
  useEffect(() => {
    if (mode === "normal") {
      setOutcome((o) => ({ ...o, account: "done" }));
      setIndex((i) => Math.max(i, 1));
    }
  }, [mode]);

  // A normal (already-bootstrapped) instance requires a session to run the rest of the wizard;
  // redirect to /login rather than rendering steps the visitor can't complete.
  useEffect(() => {
    if (mode === "normal" && !session.isPending && session.data === null) {
      navigate({ to: "/login" });
    }
  }, [mode, session.isPending, session.data, navigate]);

  if (mode === null || (mode === "normal" && session.isPending)) return null;
  if (mode === "normal" && session.data === null) return null;

  const current = steps[Math.min(index, steps.length - 1)]!;
  const advance = (result: "done" | "skipped") => {
    setOutcome((o) => ({ ...o, [current]: result }));
    setIndex((i) => i + 1);
  };
  const finishLater = () => {
    setOutcome((o) => {
      const n = { ...o };
      steps.slice(index, -1).forEach((s) => {
        n[s] ??= "skipped";
      });
      return n;
    });
    setIndex(steps.length - 1);
  };
  const stepperItems = steps.map((s) => ({
    key: s,
    label: t(`setup.steps.${s}`),
    state: (s === current ? "current" : (outcome[s] ?? "todo")) as StepState,
  }));
  const common = {
    onDone: () => advance("done"),
    onSkip: () => advance("skipped"),
    onFinishLater: finishLater,
  };

  return (
    <main className="mx-auto mt-10 max-w-3xl p-4">
      <Stepper steps={stepperItems} />
      <section className="mt-6 rounded-lg bg-surface-muted p-6">
        {current === "account" && (
          <AccountStep onDone={() => advance("done")} />
        )}
        {current === "household" && <HouseholdStep {...common} />}
        {current === "integrations" && <IntegrationsStep {...common} />}
        {current === "categories" && <CategoriesStep {...common} />}
        {current === "review" && (
          <ReviewStep
            steps={steps.filter((s) => s !== "review")}
            outcome={outcome}
            // The account cannot be re-created once it exists, so it is not editable here.
            locked={["account"]}
            onEdit={(s) => setIndex(steps.indexOf(s))}
          />
        )}
      </section>
    </main>
  );
}
