import { useConnections } from "@/features/accounts/useAccounts";
import { useEnableBankingCertificate, useSettingsSchema } from "../useSettings";
import { useFinpanelAddress } from "./useFinpanelAddress";
import { useEbGuideProgress } from "./useEbGuideProgress";
import { stepsFor, type Env, type StepDef, type StepId } from "./steps";

export const APP_ID_KEY = "enable_banking.app_id";

/**
 * Where the person stands in the Enable Banking guide: each step's done state (derived from
 * the server where finpanel can see it, ticked in this browser where only Enable Banking can),
 * the steps of the chosen environment, and the step to resume at.
 */
export function useEbGuideStatus() {
  const progress = useEbGuideProgress();
  const address = useFinpanelAddress();
  const certificate = useEnableBankingCertificate();
  const schema = useSettingsSchema();
  const connections = useConnections();

  // Numbering follows Production until a choice is made: it is the default path.
  const env: Env = progress.env ?? "production";
  const steps: StepDef[] = stepsFor(env);

  const appIdSetting = schema.data?.find((s) => s.key === APP_ID_KEY);
  const appId =
    appIdSetting?.is_set && appIdSetting.value != null
      ? String(appIdSetting.value)
      : null;
  const fingerprint = certificate.data?.fingerprint ?? null;
  const ticked = (id: StepId) => progress.ticked.includes(id);

  const done: Record<StepId, boolean> = {
    choose:
      progress.env === "sandbox" ||
      (progress.env === "production" &&
        !!address.redirect?.startsWith("https://")),
    policies: ticked("policies"),
    start: ticked("start"),
    key: ticked("key"),
    details: ticked("details"),
    certificate:
      !!fingerprint &&
      ticked("certificate") &&
      progress.certificateFor === fingerprint,
    appId: !!appId && progress.probeOkFor === appId,
    link: ticked("link"),
    connect: (connections.data?.length ?? 0) > 0,
  };

  // Until the server has answered, "the first step not done" could still move.
  const settled =
    !address.isPending &&
    !certificate.isPending &&
    !schema.isPending &&
    !connections.isPending;
  const firstUnfinished = (steps.find((s) => !done[s.id]) ?? steps.at(-1)!).id;
  const resume =
    progress.current &&
    (progress.current === "finished" ||
      steps.some((s) => s.id === progress.current))
      ? progress.current
      : firstUnfinished;

  return {
    progress,
    env,
    steps,
    done,
    appId,
    certificate,
    settled,
    /** Where the guide opens when nothing asks for a step. */
    resume,
    /** Whether the person has begun (picked, ticked or moved), for the card's line. */
    started:
      progress.env !== null ||
      progress.ticked.length > 0 ||
      progress.current !== null,
    numberOf: (id: string) => steps.findIndex((s) => s.id === id) + 1,
  };
}

export type EbGuideStatus = ReturnType<typeof useEbGuideStatus>;
