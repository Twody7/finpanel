import { Fragment, useId, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Search, type LucideIcon } from "lucide-react";
import type { TFunction } from "i18next";
import type { SettingView, ProbeResult } from "./useSettings";
import { useProbeGroups } from "./useSettings";
import { SettingField } from "./SettingField";
import { SettingGuide } from "./SettingGuide";
import { ProviderIcon, type ProviderId } from "./ProviderIcon";
import { EnableBankingCard } from "./EnableBankingCard";
import { GoogleDriveCard } from "@/features/gdrive/GoogleDriveCard";
import { gdriveProbeText } from "@/features/gdrive/messages";
import { gdriveKeys } from "@/features/gdrive/useGdrive";
import { APP_ID_KEY } from "./ebGuide/useEbGuideStatus";
import { stepNumber } from "./ebGuide/steps";
import {
  progressActions,
  useEbGuideProgress,
} from "./ebGuide/useEbGuideProgress";
import { useGuide } from "@/app/guide";
import type { ShortGuide } from "@/shared/guide/types";
import { KEY_GUIDES } from "./shortGuides";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING } from "@/shared/ui/Card";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";

// Which field gets an above-the-field SettingGuide, under which i18n prefix, and the short
// guide its button opens in the side panel. The two price-provider keys share a "pricing"
// group but each gets its own guide.
// Enable Banking's whole card (guide, certificate, callback URL, App ID, private key) is
// owned by EnableBankingCard instead - see the group === "enable_banking" branch below - and
// Google Drive's (client ID, secret, connection) by GoogleDriveCard.
const FIELD_GUIDES: Record<
  string,
  { i18nKey: string; guide: ShortGuide; provider?: ProviderId }
> = {
  "pricing.alpha_vantage.api_key": {
    i18nKey: "settings.guide.pricing.alpha_vantage",
    guide: KEY_GUIDES["alpha-vantage"],
    provider: "alpha_vantage",
  },
  "pricing.coingecko.api_key": {
    i18nKey: "settings.guide.pricing.coingecko",
    guide: KEY_GUIDES.coingecko,
    provider: "coingecko",
  },
  "search.brave_api_key": {
    i18nKey: "settings.guide.search.brave",
    guide: KEY_GUIDES.brave,
    provider: "brave",
  },
};

// A heading and a sentence above a field that needs context but no setup guide, in the
// guide's slot: the search engine's column says what its button does and what leaves
// finpanel. The heading lines its column up with the provider header beside it; it is not a
// brand, so it takes an icon, not a mark.
const FIELD_NOTES: Record<
  string,
  { title: string; icon: LucideIcon; note: string }
> = {
  "expenses.search_engine": {
    title: "settings.search.title",
    icon: Search,
    note: "settings.search.note",
  },
};

/** In the grid, switches come after the fields with a guide beside them. */
function gridOrder(items: SettingView[], layout: string) {
  if (layout !== "grid") return items;
  return [
    ...items.filter((i) => i.type !== "boolean"),
    ...items.filter((i) => i.type === "boolean"),
  ];
}

type Props = {
  items: SettingView[];
  onSave: (key: string, value: unknown) => unknown;
  /** Must resolve (or reject) so a failed delete can be reported instead of swallowed. */
  onClear: (key: string) => Promise<unknown>;
  onProbe: (group: string) => Promise<ProbeResult>;
  groups?: string[];
  /** False when a host card already supplies the heading and the card chrome. */
  renderHeading?: boolean;
  /**
   * `"stack"` (the default) keeps every other consumer exactly as it was: fields queue
   * vertically in a `max-w-2xl` column. `"inline"` lets short fields (the security group's
   * three retention integers) sit side by side on one row instead of one-per-line down a
   * card that has the width to spare - each field keeps its own bounded measure (`w-32` for
   * an integer), so the row just wraps once it runs out of track. `"grid"` is for the
   * admin Integrations tab's price-provider group: two fields with their own guide, each
   * keeping its own field measure, side by side instead of queueing under one another.
   */
  fieldLayout?: "stack" | "inline" | "grid";
  /**
   * `"stack"` (the default) is for a host that already supplies the card (the setup
   * wizard's step): groups follow one another as plain sections divided by a rule, so no
   * card lands inside a card. `"grid"` is the admin IntegrationsTab's arrangement, straight
   * on the page - the governing grid-of-cards rule, each group its own card spanning both
   * columns (Enable Banking and Price providers are both full-width blocks here).
   */
  cardLayout?: "stack" | "grid";
  /** A card of the host's own after a group's (Kraken's after Enable Banking's on the
   *  Integrations tab): rendered as the next item of the grid. */
  insertAfter?: Record<string, ReactNode>;
};

/** A probe that isn't implemented yet is not a failure: reporting one during setup reads as
 *  a broken integration exactly when the user is deciding whether to trust the thing. */
function probeTextTone(result: ProbeResult): string {
  if (result.status === "ok") return "text-success";
  return result.status === "not_implemented"
    ? "text-text-muted"
    : "text-danger";
}

/**
 * What a test found, in a sentence that names the next step. A failure with a reason code
 * reads from the code, never from the provider's prose; one without (an older server, a
 * network error) falls back to the detail. `guideStep` is the number of the guide's
 * certificate step in the environment being followed. Google Drive's reads in its own words.
 */
function probeResultText(
  t: TFunction,
  result: ProbeResult,
  guideStep: number,
  group: string,
): string {
  if (group === "gdrive" && result.status !== "not_implemented")
    return gdriveProbeText(t, result);
  if (result.status === "ok") return t("settings.probe.ok");
  if (result.status === "not_implemented")
    return t("settings.probe.notImplemented");
  switch (result.reason) {
    case "missing_key":
    case "missing_both":
      return t(`settings.probe.reason.${result.reason}`, { n: guideStep });
    case "rate_limited":
      // Up to an hour: seconds read as a count down only while they are few.
      return !result.retry_after
        ? t("settings.probe.reason.rate_limitedNoWait")
        : result.retry_after < 90
          ? t("settings.probe.reason.rate_limited", {
              seconds: result.retry_after,
            })
          : t("settings.probe.reason.rate_limitedMinutes", {
              minutes: Math.ceil(result.retry_after / 60),
            });
    case "refused":
      return result.code
        ? t("settings.probe.reason.refused", { code: result.code })
        : t("settings.probe.reason.refusedNoCode");
    case "missing_app_id":
    case "auth_rejected":
    case "unreachable":
      return t(`settings.probe.reason.${result.reason}`);
    default:
      return t("settings.probe.failed", { detail: result.detail });
  }
}

/** A UUID: every Enable Banking Application ID seen so far is one. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Application ID as Enable Banking's card shows it, minus what comes along when it is
 * copied from there: spaces and line breaks, and one pair of surrounding brackets.
 */
export function normaliseAppId(value: string): string {
  const v = value.replace(/\s+/g, "");
  const bracketed = /^\((.*)\)$/.exec(v) ?? /^\[(.*)\]$/.exec(v);
  return bracketed ? bracketed[1]! : v;
}

/**
 * Where in the Enable Banking setup guide a failed test is fixed. The other reasons (an
 * empty Application ID, the network, a rate limit) are fixed here, not there.
 */
const GUIDE_STEP_FOR_REASON: Partial<
  Record<NonNullable<ProbeResult["reason"]>, string>
> = {
  missing_key: "certificate",
  // The key comes first in the guide, so a test with neither starts there.
  missing_both: "certificate",
  auth_rejected: "certificate",
  refused: "troubleshoot",
};

type CoerceOutcome =
  { ok: true; value: unknown } | { ok: false; error: string };

// Drafts are always kept as strings (every input, including the Switch, stringifies its
// value via onDraft), so saving must coerce each dirty key back to the type its descriptor
// expects - otherwise an integer setting would PUT a string and 400, and a boolean would
// never round-trip at all.
function coerceDraft(
  item: SettingView,
  draft: string,
  t: TFunction,
): CoerceOutcome {
  switch (item.type) {
    case "integer": {
      const trimmed = draft.trim();
      const n = Number(trimmed);
      if (trimmed === "" || !Number.isInteger(n)) {
        return { ok: false, error: t("settings.errors.integer") };
      }
      return { ok: true, value: n };
    }
    case "boolean":
      return { ok: true, value: draft === "true" };
    case "json":
      try {
        return { ok: true, value: JSON.parse(draft) };
      } catch {
        return { ok: false, error: t("settings.errors.json") };
      }
    default: {
      if (item.key !== APP_ID_KEY) return { ok: true, value: draft };
      const appId = normaliseAppId(draft);
      return appId && !UUID.test(appId)
        ? { ok: false, error: t("settings.eb.appIdInvalid") }
        : { ok: true, value: appId };
    }
  }
}

export function IntegrationsForm({
  items,
  onSave,
  onClear,
  onProbe,
  groups,
  renderHeading = true,
  fieldLayout = "stack",
  cardLayout = "stack",
  insertAfter,
}: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const { openGuide } = useGuide();
  const guideEnv = useEbGuideProgress().env ?? "production";
  const certificateStep = stepNumber(guideEnv, "certificate")!;
  const probeGroups = useProbeGroups();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [replacing, setReplacing] = useState<Record<string, boolean>>({});
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>(
    {},
  );
  const [probing, setProbing] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [saveErrors, setSaveErrors] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const filtered = groups
    ? items.filter((i) => groups.includes(i.group))
    : items;
  const byGroup = new Map<string, SettingView[]>();
  // With `groups`, the cards follow that order rather than the server's registration order,
  // which would otherwise decide which card comes first.
  for (const group of groups ?? []) {
    if (filtered.some((i) => i.group === group)) byGroup.set(group, []);
  }
  for (const item of filtered) {
    const list = byGroup.get(item.group) ?? [];
    list.push(item);
    byGroup.set(item.group, list);
  }

  const setDraft = (key: string, value: string) => {
    setDrafts((d) => ({ ...d, [key]: value }));
    setFieldErrors((e) => {
      if (!(key in e)) return e;
      const n = { ...e };
      delete n[key];
      return n;
    });
  };

  // Checked when the person leaves the field (and again on Save), never while typing.
  function checkOnBlur(item: SettingView) {
    if (item.key !== APP_ID_KEY) return;
    const draft = drafts[item.key];
    if (draft === undefined) return;
    const outcome = coerceDraft(item, draft, t);
    if (!outcome.ok)
      setFieldErrors((e) => ({ ...e, [item.key]: outcome.error }));
  }

  function renderField(item: SettingView) {
    return (
      <SettingField
        key={item.key}
        item={item}
        draft={drafts[item.key]}
        replacing={!!replacing[item.key]}
        error={fieldErrors[item.key]}
        onDraft={(v) => setDraft(item.key, v)}
        onBlur={() => checkOnBlur(item)}
        onReplace={() => setReplacing((r) => ({ ...r, [item.key]: true }))}
        onCancelReplace={() => cancelReplace(item.key)}
        onClear={() => void clearKey(item.group, item.key)}
      />
    );
  }

  function cancelReplace(key: string) {
    setReplacing((r) => {
      const n = { ...r };
      delete n[key];
      return n;
    });
    setDrafts((d) => {
      const n = { ...d };
      delete n[key];
      return n;
    });
  }

  // Clearing a secret used to be fire-and-forget: a failed delete showed nothing at all and
  // the field still read "Configured", so the user believed a secret was gone when it wasn't.
  async function clearKey(group: string, key: string) {
    setSaveErrors((e) => {
      const n = { ...e };
      delete n[group];
      return n;
    });
    try {
      await onClear(key);
      toast.push({ kind: "success", message: t("settings.cleared") });
    } catch (err) {
      setSaveErrors((e) => ({ ...e, [group]: errorMessage(err, t) }));
    } finally {
      refreshGroupStatus(group);
    }
  }

  // Google Drive's card says whether a client is saved (`configured`): read it again after
  // the client changed, or Connect lags behind Save.
  function refreshGroupStatus(group: string) {
    if (group === "gdrive")
      void qc.invalidateQueries({ queryKey: gdriveKeys.status });
  }

  async function saveGroup(group: string, groupItems: SettingView[]) {
    const dirtyKeys = groupItems
      .map((item) => item.key)
      .filter((key) => Object.prototype.hasOwnProperty.call(drafts, key));
    const byKey = new Map(groupItems.map((item) => [item.key, item]));

    const toSave: { key: string; value: unknown }[] = [];
    const newFieldErrors: Record<string, string> = {};
    for (const key of dirtyKeys) {
      const item = byKey.get(key);
      if (!item) continue;
      const outcome = coerceDraft(item, drafts[key]!, t);
      if (outcome.ok) {
        toSave.push({ key, value: outcome.value });
      } else {
        newFieldErrors[key] = outcome.error;
      }
    }
    if (Object.keys(newFieldErrors).length > 0) {
      setFieldErrors((e) => ({ ...e, ...newFieldErrors }));
      return;
    }

    setSaving((s) => ({ ...s, [group]: true }));
    setSaveErrors((e) => {
      const n = { ...e };
      delete n[group];
      return n;
    });
    try {
      for (const { key, value } of toSave) {
        await onSave(key, value);
      }
      setDrafts((d) => {
        const n = { ...d };
        dirtyKeys.forEach((key) => delete n[key]);
        return n;
      });
      setReplacing((r) => {
        const n = { ...r };
        dirtyKeys.forEach((key) => delete n[key]);
        return n;
      });
    } catch (err) {
      setSaveErrors((e) => ({ ...e, [group]: errorMessage(err, t) }));
    } finally {
      setSaving((s) => ({ ...s, [group]: false }));
      refreshGroupStatus(group);
    }
  }

  async function probeGroup(group: string) {
    setProbing((p) => ({ ...p, [group]: true }));
    // The guide's Application ID step is done once the latest test of this saved ID passed;
    // any other outcome, a throw included, takes the tick away.
    const recordForGuide = (ok: boolean) => {
      if (group !== "enable_banking") return;
      const saved = items.find((i) => i.key === APP_ID_KEY);
      progressActions.recordProbe(
        saved?.is_set && saved.value != null ? String(saved.value) : null,
        ok,
      );
    };
    try {
      const result = await onProbe(group);
      setProbeResults((r) => ({ ...r, [group]: result }));
      recordForGuide(result.status === "ok");
    } catch (err) {
      setProbeResults((r) => ({
        ...r,
        [group]: { status: "failed", detail: errorMessage(err, t) },
      }));
      recordForGuide(false);
    } finally {
      setProbing((p) => ({ ...p, [group]: false }));
    }
  }

  const headingBase = useId();
  // On the page each group is a card under the page's h1; inside a host's step it sits
  // under that step's own h2.
  const Heading = cardLayout === "grid" ? "h2" : "h3";

  return (
    <div
      className={
        cardLayout === "grid"
          ? // Cards in a row stretch to the tallest (the CardRow rule).
            "grid grid-cols-1 gap-6 xl:grid-cols-2"
          : "flex flex-col gap-6"
      }
    >
      {/* A host card whose group isn't there (no settings of it in the schema) still shows,
          first. One list with the group cards, keyed by its group, so once the group arrives
          React moves it into place rather than mounting it again: nothing typed is lost. */}
      {[
        ...Object.entries(insertAfter ?? {})
          .filter(([group]) => !byGroup.has(group))
          .map(([group, node]) => (
            <Fragment key={`after-${group}`}>{node}</Fragment>
          )),
        ...[...byGroup.entries()].flatMap(([group, groupItems]) => {
          const canProbe = (probeGroups.data ?? []).includes(group);
          const dirty = groupItems.some((item) =>
            Object.prototype.hasOwnProperty.call(drafts, item.key),
          );
          const headingId = `${headingBase}-${group}`;
          const result = probeResults[group];
          const guideStep =
            group === "enable_banking" && result?.reason
              ? GUIDE_STEP_FOR_REASON[result.reason]
              : undefined;
          // Pressing Save with nothing edited used to do nothing at all, silently. The probe
          // result reads first (it reports on what is saved); then the supporting Test
          // connection, then Save, the primary, rightmost.
          const actions = (
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              {/* A failure is a sentence (what is missing, what to do): text, not a badge. */}
              {probeResults[group] && (
                <p
                  role="status"
                  className={`mr-auto max-w-prose text-sm ${probeTextTone(probeResults[group]!)}`}
                >
                  {probeResultText(
                    t,
                    probeResults[group]!,
                    certificateStep,
                    group,
                  )}
                </p>
              )}
              {guideStep && (
                <Button
                  variant="secondary"
                  onClick={() =>
                    openGuide("enable-banking", { step: guideStep })
                  }
                >
                  {guideStep === "certificate"
                    ? t("settings.probe.openGuideAt", { n: certificateStep })
                    : t("settings.ebGuide.openGuide")}
                </Button>
              )}
              {canProbe && dirty && (
                <span className="text-xs text-text-muted">
                  {t("settings.saveFirst")}
                </span>
              )}
              {canProbe && (
                <Button
                  variant="secondary"
                  // The test reads what is saved; testing old values beside unsaved edits misleads.
                  disabled={dirty}
                  loading={!!probing[group]}
                  onClick={() => void probeGroup(group)}
                >
                  {t("settings.test")}
                </Button>
              )}
              <Button
                disabled={!!saving[group] || !dirty}
                loading={!!saving[group]}
                onClick={() => void saveGroup(group, groupItems)}
              >
                {t("common.save")}
              </Button>
            </div>
          );
          const chrome = !renderHeading
            ? ""
            : cardLayout === "grid"
              ? `${CARD} ${CARD_PADDING} xl:col-span-2`
              : // A rule between consecutive groups stands in for the card edge.
                "border-t border-border pt-6 first:border-t-0 first:pt-0";
          return [
            <section
              key={group}
              aria-labelledby={renderHeading ? headingId : undefined}
              // The cards' two columns (Enable Banking's, Google Drive's, the providers')
              // follow the card's own width: a docked guide narrows the page, not the window.
              className={`flex flex-col gap-4 [container-type:inline-size] ${chrome}`}
            >
              {renderHeading && (
                <Heading
                  id={headingId}
                  className="flex items-center gap-2 text-base font-semibold text-text"
                >
                  {group === "enable_banking" && (
                    <ProviderIcon provider="enable_banking" />
                  )}
                  {group === "gdrive" && <ProviderIcon provider="gdrive" />}
                  {t(`settings.groups.${group}`)}
                </Heading>
              )}
              {group === "gdrive" ? (
                (() => {
                  const field = (key: string) =>
                    groupItems.find((i) => i.key === key);
                  const id = field("gdrive.client_id");
                  const secret = field("gdrive.client_secret");
                  return (
                    <GoogleDriveCard
                      clientIdField={id && renderField(id)}
                      clientSecretField={secret && renderField(secret)}
                      actions={actions}
                      credentialsDirty={dirty}
                      // A test of the old connection says nothing about the new one.
                      onConnectionChange={() =>
                        setProbeResults((r) => {
                          if (!("gdrive" in r)) return r;
                          const next = { ...r };
                          delete next.gdrive;
                          return next;
                        })
                      }
                    />
                  );
                })()
              ) : group === "enable_banking" ? (
                (() => {
                  const appId = groupItems.find(
                    (i) => i.key === "enable_banking.app_id",
                  )!;
                  const privateKey = groupItems.find(
                    (i) => i.key === "enable_banking.private_key",
                  )!;
                  return (
                    <EnableBankingCard
                      appId={appId}
                      appIdField={renderField(appId)}
                      privateKeyField={renderField(privateKey)}
                      // The group's Save/Test row sits under the Application ID field inside
                      // the card's right-hand column instead of below the whole card.
                      actions={actions}
                    />
                  );
                })()
              ) : (
                <>
                  <div
                    className={
                      // A flex row sized fields by their *labels*, not their w-32 inputs, so
                      // three retention integers used to strand "Maximum session duration
                      // (hours)" on a row of its own. Their card now spans the tab's width,
                      // so all three share a line, held together (max-w-3xl) rather than
                      // spread across it; items-end shares a baseline despite labels
                      // wrapping to different heights.
                      fieldLayout === "inline"
                        ? "grid w-full max-w-3xl grid-cols-1 items-end gap-4 sm:grid-cols-3"
                        : fieldLayout === "grid"
                          ? "grid w-full gap-6 [@container(min-width:48rem)]:grid-cols-2"
                          : "flex w-full max-w-2xl flex-col gap-4"
                    }
                  >
                    {gridOrder(groupItems, fieldLayout).map((item) => {
                      const fieldGuide = FIELD_GUIDES[item.key];
                      const fieldNote = FIELD_NOTES[item.key];
                      // A switch in the grid is a line under the providers, across both
                      // columns: in a column of its own it would be pushed down beside the
                      // other's key field and leave a hole above it.
                      const wide =
                        fieldLayout === "grid" && item.type === "boolean";
                      return (
                        // h-full + mt-auto on the field below bottom-align the two provider
                        // columns' controls regardless of how many lines their prose wraps to.
                        <div
                          key={item.key}
                          className={`flex h-full flex-col gap-3${wide ? " [@container(min-width:48rem)]:col-span-2" : ""}`}
                        >
                          {fieldGuide && (
                            <SettingGuide
                              i18nKey={fieldGuide.i18nKey}
                              guide={fieldGuide.guide}
                              provider={fieldGuide.provider}
                            />
                          )}
                          {fieldNote && (
                            <div className="flex flex-col gap-2 text-sm">
                              {/* ProviderHeader's exact look, so both columns' tops line up. */}
                              <div className="flex items-center gap-2 text-sm font-semibold">
                                <fieldNote.icon
                                  aria-hidden="true"
                                  className="h-5 w-5 shrink-0 text-text-muted"
                                />
                                <span>{t(fieldNote.title)}</span>
                              </div>
                              <p className="max-w-prose text-text-muted">
                                {t(fieldNote.note)}
                              </p>
                            </div>
                          )}
                          <div className="mt-auto">{renderField(item)}</div>
                        </div>
                      );
                    })}
                  </div>
                  {actions}
                </>
              )}
              {saveErrors[group] && (
                <Alert tone="danger" role="alert">
                  {saveErrors[group]}
                </Alert>
              )}
            </section>,
            insertAfter?.[group] !== undefined && (
              <Fragment key={`after-${group}`}>{insertAfter[group]}</Fragment>
            ),
          ];
        }),
      ]}
    </div>
  );
}
