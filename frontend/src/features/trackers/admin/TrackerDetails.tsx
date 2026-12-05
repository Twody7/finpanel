import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { useToast } from "@/shared/ui/Toast";
import { Segmented } from "@/features/networth/Segmented";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import type { Category } from "@/features/categories/useCategories";
import {
  useTrackerMutations,
  type Tracker,
  type TrackerFollowBy,
  type TrackerKind,
  type TrackerPatch,
} from "../api";
import { followOf, kindOf } from "./kinds";

const KINDS: TrackerKind[] = ["in", "out", "both"];
const FOLLOW: TrackerFollowBy[] = ["time", "total"];

/** A name refusal in the person's terms: the server's duplicate refusal (409) names the
 *  tracker that has it. */
function nameError(e: unknown, name: string, t: TFunction) {
  return isApiError(e) && e.status === 409
    ? t("trackers.admin.nameTaken", { name })
    : errorMessage(e, t);
}

function KindField({
  value,
  onChange,
  locked = {},
}: {
  value: TrackerKind;
  onChange: (k: TrackerKind) => void;
  /** The kinds that would drop a side that has categories. */
  locked?: Partial<Record<TrackerKind, boolean>>;
}) {
  const { t } = useTranslation();
  const hint = [
    t(`trackers.admin.kindHint.${value}`),
    ...(["in", "out"] as const)
      .filter((k) => locked[k])
      .map((k) => t(`trackers.admin.kindLocked.${k}`)),
  ].join(" ");
  return (
    <div className="max-w-md">
      <Segmented
        label={t("trackers.admin.kind")}
        hint={hint}
        value={value}
        onChange={onChange}
        options={KINDS.map((k) => ({
          value: k,
          label: t(`trackers.admin.kinds.${k}`),
          disabled: locked[k],
        }))}
      />
    </div>
  );
}

function FollowByField({
  value,
  onChange,
  undated = 0,
  busy,
}: {
  value: TrackerFollowBy;
  onChange: (f: TrackerFollowBy) => void;
  /** Entries without a date that are the tracker's: where they go on Over time. */
  undated?: number;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const hint = [
    t(`trackers.admin.followHint.${value}`),
    value === "time" && undated > 0
      ? t("trackers.admin.followUndated", { count: undated })
      : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="max-w-md" aria-busy={busy || undefined}>
      <Segmented
        label={t("trackers.admin.followBy")}
        hint={hint}
        value={value}
        onChange={onChange}
        options={FOLLOW.map((f) => ({
          value: f,
          label: t(`trackers.admin.follow.${f}`),
        }))}
      />
    </div>
  );
}

export function AddTrackerDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: (tracker: Tracker) => void;
}) {
  const { t } = useTranslation();
  const { create } = useTrackerMutations();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TrackerKind>("both");
  const [followBy, setFollowBy] = useState<TrackerFollowBy>("time");
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!open) return;
    setName("");
    setKind("both");
    setFollowBy("time");
    setError(undefined);
    create.reset();
    // Each opening starts afresh; `create` is a new object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const check = () => {
    const ok = name.trim() !== "";
    setError(ok ? undefined : t("trackers.admin.nameError"));
    return ok;
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={t("trackers.admin.addTitle")}
      initialFocus={nameRef}
      closeDisabled={create.isPending}
    >
      {open && (
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!check()) return;
            const trimmed = name.trim();
            create.mutate(
              { name: trimmed, kind, follow_by: followBy },
              {
                onSuccess: onAdded,
                onError: (err) => setError(nameError(err, trimmed, t)),
              },
            );
          }}
        >
          <Input
            ref={nameRef}
            label={t("trackers.admin.name")}
            value={name}
            maxLength={40}
            autoComplete="off"
            className="w-full max-w-sm"
            error={error}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              if (error || name !== "") check();
            }}
          />
          <KindField value={kind} onChange={setKind} />
          <FollowByField value={followBy} onChange={setFollowBy} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" loading={create.isPending}>
              {t("trackers.admin.add")}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

type DetailsProps = {
  tracker: Tracker;
  /** Why the last archive or restore failed, shown in the card. */
  error?: string | null;
  /** The tracker's own categories, archived ones included. */
  categories: Category[];
  onArchive: (tracker: Tracker) => void;
  onDelete: (tracker: Tracker) => void;
  onRestore: (tracker: Tracker) => void;
};

function DetailsCard({
  tracker,
  actions,
  footer,
  error,
  children,
}: {
  tracker: Tracker;
  actions?: ReactNode;
  footer: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4`}
    >
      <SectionHeader titleId={titleId} title={tracker.name} actions={actions} />
      {children}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      {footer}
    </section>
  );
}

/** Name, kind, Archive and Delete. Each saves on its own: no form-wide Save to forget. */
export function TrackerDetails(props: DetailsProps) {
  return props.tracker.archived_at ? (
    <ArchivedDetails {...props} />
  ) : (
    <ActiveDetails {...props} />
  );
}

function DeleteButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="danger-outline"
      icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
      onClick={onClick}
    >
      {t("trackers.admin.delete")}
    </Button>
  );
}

function ActiveDetails({
  tracker,
  categories,
  error,
  onArchive,
  onDelete,
}: DetailsProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { update } = useTrackerMutations();
  const [name, setName] = useState(tracker.name);
  const [nameErr, setNameErr] = useState<string>();
  const [kindErr, setKindErr] = useState<string | null>(null);
  const [followErr, setFollowErr] = useState<string | null>(null);
  const focused = useRef(false);
  // A rename elsewhere (or the person's own save) shows here, never under the cursor.
  useEffect(() => {
    if (!focused.current) setName(tracker.name);
  }, [tracker.name]);

  const saved = () =>
    toast.push({ kind: "success", message: t("common.saved") });
  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed === "") {
      setNameErr(t("trackers.admin.nameError"));
      return;
    }
    setNameErr(undefined);
    setName(trimmed);
    if (trimmed === tracker.name) return;
    update.mutate(
      { id: tracker.id, patch: { name: trimmed } },
      {
        onSuccess: saved,
        onError: (e) => setNameErr(nameError(e, trimmed, t)),
      },
    );
  };

  const kind = kindOf(tracker);
  const followBy = followOf(tracker);
  // Archived categories hold the kind too: the server refuses while any category of the
  // dropped kind exists (they keep their entries, which would land on a side it lacks).
  const locked = {
    in: categories.some((c) => c.kind === "expense"),
    out: categories.some((c) => c.kind === "income"),
  };
  const changeKind = (next: TrackerKind) => {
    if (next === kind) return;
    // A side the new kind lacks is switched off in the same save (the server refuses a
    // one-sided tracker that still counts the other side).
    const patch: TrackerPatch = { kind: next };
    if (next === "in" && tracker.spending_counted_in)
      patch.spending_counted_in = null;
    if (next === "out" && tracker.income_counted_in)
      patch.income_counted_in = null;
    setKindErr(null);
    update.mutate(
      { id: tracker.id, patch },
      { onSuccess: saved, onError: (e) => setKindErr(errorMessage(e, t)) },
    );
  };

  const changeFollowBy = (next: TrackerFollowBy) => {
    if (next === followBy) return;
    setFollowErr(null);
    // Nothing is held locally: a failed save leaves the stored value showing.
    update.mutate(
      { id: tracker.id, patch: { follow_by: next } },
      { onSuccess: saved, onError: (e) => setFollowErr(errorMessage(e, t)) },
    );
  };

  return (
    <DetailsCard
      tracker={tracker}
      error={error}
      actions={
        <Link
          to="/trackers/{-$tab}"
          params={{ tab: tracker.id }}
          className="link text-sm"
        >
          {t("trackers.admin.openPage")}
        </Link>
      }
      footer={
        <DetailsActions
          tracker={tracker}
          onDelete={onDelete}
          primary={
            <Button
              variant="secondary"
              icon={<Archive aria-hidden="true" className="h-4 w-4" />}
              onClick={() => onArchive(tracker)}
            >
              {t("trackers.admin.archive")}
            </Button>
          }
        />
      }
    >
      <Input
        label={t("trackers.admin.name")}
        value={name}
        maxLength={40}
        autoComplete="off"
        className="w-full max-w-sm"
        error={nameErr}
        onChange={(e) => setName(e.target.value)}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
          commitName();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitName();
          }
          if (e.key === "Escape") {
            // Inside no dialog here, so Escape only puts the stored name back.
            setName(tracker.name);
            setNameErr(undefined);
          }
        }}
      />
      <KindField value={kind} onChange={changeKind} locked={locked} />
      {kindErr && (
        <Alert tone="danger" role="alert">
          {kindErr}
        </Alert>
      )}
      <FollowByField
        value={followBy}
        onChange={changeFollowBy}
        undated={tracker.undated}
        busy={update.isPending}
      />
      {followErr && (
        <Alert tone="danger" role="alert">
          {followErr}
        </Alert>
      )}
    </DetailsCard>
  );
}

/** Read-only: an archived tracker is changed only once restored. */
function ArchivedDetails({
  tracker,
  error,
  onDelete,
  onRestore,
}: DetailsProps) {
  const { t } = useTranslation();
  return (
    <DetailsCard
      tracker={tracker}
      error={error}
      actions={
        <Button
          variant="secondary"
          size="sm"
          icon={<ArchiveRestore aria-hidden="true" className="h-4 w-4" />}
          onClick={() => onRestore(tracker)}
        >
          {t("trackers.admin.restore")}
        </Button>
      }
      footer={<DetailsActions tracker={tracker} onDelete={onDelete} />}
    >
      <p className="text-sm text-text-muted">
        {t("trackers.admin.archivedNote")}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-text-muted">{t("trackers.admin.kind")}</dt>
        <dd>{t(`trackers.admin.summaryKind.${kindOf(tracker)}`)}</dd>
        <dt className="text-text-muted">{t("trackers.admin.followBy")}</dt>
        <dd>{t(`trackers.admin.follow.${followOf(tracker)}`)}</dd>
      </dl>
    </DetailsCard>
  );
}

/** Bottom-right: Delete only while nothing uses the tracker (first, so the action every
 *  tracker has keeps the outer slot), else a line saying why it can only be archived. */
function DetailsActions({
  tracker,
  onDelete,
  primary,
}: {
  tracker: Tracker;
  onDelete: (tracker: Tracker) => void;
  primary?: ReactNode;
}) {
  const { t } = useTranslation();
  if (tracker.in_use && !primary) return null;
  return (
    <div className="mt-auto flex flex-wrap items-center justify-end gap-2">
      {tracker.in_use ? (
        <p className="mr-auto text-xs text-text-muted">
          {t("trackers.admin.inUse")}
        </p>
      ) : (
        <DeleteButton onClick={() => onDelete(tracker)} />
      )}
      {primary}
    </div>
  );
}

/** Confirms deleting a tracker nothing uses. Its own accounts are freed and shown in
 *  Expenses again, so none of their entries goes missing. */
export function DeleteTrackerDialog({
  tracker,
  onDone,
  onCancel,
}: {
  tracker: Tracker | null;
  onDone: (tracker: Tracker) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { remove } = useTrackerMutations();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [tracker]);
  return (
    <ConfirmDialog
      open={!!tracker}
      title={t("trackers.admin.deleteTitle", { name: tracker?.name ?? "" })}
      body={
        tracker?.account_ids.length
          ? t("trackers.admin.deleteBodyAccounts")
          : t("trackers.admin.deleteBody")
      }
      confirmLabel={t("trackers.admin.delete")}
      loading={remove.isPending}
      error={error}
      onConfirm={() => {
        if (!tracker) return;
        remove.mutate(
          { id: tracker.id, name: tracker.name, showInExpenses: true },
          {
            onSuccess: () => onDone(tracker),
            onError: (e) => setError(errorMessage(e, t)),
          },
        );
      }}
      onCancel={onCancel}
    />
  );
}
