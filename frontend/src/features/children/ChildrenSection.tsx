import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Trash2, UserRoundPlus } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { IconButton } from "@/shared/ui/IconButton";
import { Input } from "@/shared/ui/Input";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Switch } from "@/shared/ui/Switch";
import { useToast } from "@/shared/ui/Toast";
import {
  useAddChild,
  useChildren,
  useRemoveChild,
  useRenameChild,
  useSwitchChildren,
  type Child,
  type Moved,
} from "./api";
import { ChildMark } from "./ChildMark";

type T = ReturnType<typeof useTranslation>["t"];

/** "2 holdings · 1 account", without the parts at zero; "Nothing yet" with both. */
function counts(c: { holdings: number; accounts: number }, t: T) {
  const parts = [
    c.holdings ? t("children.admin.holdings", { count: c.holdings }) : null,
    c.accounts ? t("children.admin.accounts", { count: c.accounts }) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("children.admin.nothing");
}

/** What removing a child moves back to the household, in the confirm's words. */
function removeBody(c: Child, t: T) {
  if (c.holdings && c.accounts)
    return t("children.admin.removeBody.both", {
      holdings: t("children.admin.holdings", { count: c.holdings }),
      accounts: t("children.admin.accounts", { count: c.accounts }),
    });
  if (c.holdings)
    return t("children.admin.removeBody.holdings", { count: c.holdings });
  if (c.accounts)
    return t("children.admin.removeBody.accounts", { count: c.accounts });
  return t("children.admin.removeBody.none", { name: c.name });
}

/** A taken name is the server's 409; anything else is said as it comes. */
const nameError = (err: unknown, name: string, t: T) =>
  isApiError(err) && err.status === 409
    ? t("children.admin.errors.nameTaken", { name })
    : errorMessage(err, t);

/**
 * Admin → General's Children's savings (UX review §1): the switch that adds the Children page
 * and keeps children out of the household's totals, then, while on, each child with what they
 * hold, renamed inline or removed, and a field to add one. The switch is the only place
 * Children is turned on; the server refuses it off while a child owns something, and says what.
 */
export function ChildrenSection() {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const descId = useId();
  const statusId = useId();
  const children = useChildren();
  const switching = useSwitchChildren();
  const add = useAddChild();
  const rename = useRenameChild();
  const remove = useRemoveChild();
  const toast = useToast();

  const [refusal, setRefusal] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [addError, setAddError] = useState<string>();
  const [announced, setAnnounced] = useState("");
  const addRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<{
    id: string;
    text: string;
    error?: string;
  } | null>(null);
  const editRef = useRef<HTMLInputElement>(null);
  const renameRefs = useRef(new Map<string, HTMLButtonElement>());
  // Where focus goes once the list has re-rendered: a row's ✎, or the Add field.
  const [focusAfter, setFocusAfter] = useState<{ to: string }>();
  const [removing, setRemoving] = useState<Child | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const data = children.data;
  const list = data?.children ?? [];
  const cardRef = useRef<HTMLElement>(null);
  const landed = useRef(false);
  // `/admin#children` (the Children page's links): the router's own hash scroll runs before
  // this lazy tab and its list have drawn the card, so the card brings itself into view once,
  // when its data first arrives. Focus is left where it is: the person only followed a link.
  useEffect(() => {
    if (!data || landed.current) return;
    landed.current = true;
    if (window.location.hash === "#children")
      cardRef.current?.scrollIntoView({ block: "start" });
  }, [data]);
  // A refusal no longer true (everything moved out, seen on a refetch) goes by itself.
  const owning = list.filter((c) => c.holdings || c.accounts);
  const shownRefusal = refusal && owning.length > 0 ? refusal : null;

  useEffect(() => {
    if (!editing) return;
    editRef.current?.focus();
    editRef.current?.select();
    // Only when a row starts editing, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id]);

  useEffect(() => {
    if (!focusAfter) return;
    if (focusAfter.to === "add") addRef.current?.focus();
    else renameRefs.current.get(focusAfter.to)?.focus();
    setFocusAfter(undefined);
  }, [focusAfter, data]);

  async function toggle(next: boolean) {
    setRefusal(null);
    try {
      await switching.mutateAsync(next);
    } catch (err) {
      setRefusal(errorMessage(err, t));
    }
  }

  async function submitAdd(e: FormEvent) {
    e.preventDefault();
    const typed = name.trim();
    if (!typed) {
      setAddError(t("children.admin.errors.nameEmpty"));
      addRef.current?.focus();
      return;
    }
    setAddError(undefined);
    try {
      const child = await add.mutateAsync(typed);
      setName("");
      setAnnounced(t("children.admin.added", { name: child.name }));
      addRef.current?.focus();
    } catch (err) {
      setAddError(nameError(err, typed, t));
      addRef.current?.focus();
    }
  }

  function startEditing(c: Child) {
    setEditing({ id: c.id, text: c.name });
  }

  function stopEditing(id: string) {
    setEditing(null);
    setFocusAfter({ to: id });
  }

  async function saveRename(c: Child) {
    // A second Enter while the first is saving sends nothing more.
    if (!editing || rename.isPending) return;
    const typed = editing.text.trim();
    if (!typed) {
      setEditing({ ...editing, error: t("children.admin.errors.nameEmpty") });
      editRef.current?.focus();
      return;
    }
    if (typed === c.name) return stopEditing(c.id);
    try {
      const out = await rename.mutateAsync({ id: c.id, name: typed });
      toast.push({
        kind: "success",
        message: t("children.admin.renamed", { name: out.name }),
      });
      stopEditing(c.id);
    } catch (err) {
      setEditing({ ...editing, error: nameError(err, typed, t) });
      editRef.current?.focus();
    }
  }

  function onEditKey(e: KeyboardEvent<HTMLInputElement>, c: Child) {
    if (e.key === "Enter") {
      e.preventDefault();
      void saveRename(c);
    } else if (e.key === "Escape") {
      e.preventDefault();
      // The row's own Esc: never the page's (a dialog's) as well.
      e.stopPropagation();
      stopEditing(c.id);
    }
  }

  async function confirmRemove() {
    if (!removing) return;
    const c = removing;
    setRemoveError(null);
    try {
      const out = await remove.mutateAsync(c.id);
      setRemoving(null);
      if (editing?.id === c.id) setEditing(null);
      toast.push({
        kind: "success",
        message: movedMessage(c.name, out.moved),
      });
      setFocusAfter({ to: "add" });
    } catch (err) {
      setRemoveError(errorMessage(err, t));
    }
  }

  function movedMessage(childName: string, moved: Moved) {
    const parts = [
      moved.holdings
        ? t("children.admin.holdings", { count: moved.holdings })
        : null,
      moved.accounts
        ? t("children.admin.accounts", { count: moved.accounts })
        : null,
    ].filter((p): p is string => !!p);
    if (!parts.length) return t("children.admin.removed", { name: childName });
    return t("children.admin.removedMoved", {
      name: childName,
      moved: new Intl.ListFormat(i18n.language, {
        type: "conjunction",
      }).format(parts),
    });
  }

  return (
    <section
      ref={cardRef}
      id="children"
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex scroll-mt-6 flex-col gap-4`}
    >
      <SectionHeader
        titleId={titleId}
        title={t("children.admin.title")}
        description={<span id={descId}>{t("children.admin.description")}</span>}
        actions={
          data && (
            <Switch
              hideLabel
              label={t("children.admin.switch")}
              describedBy={descId}
              checked={data.enabled}
              held={switching.isPending}
              onChange={(next) => void toggle(next)}
            />
          )
        }
      />
      {children.isError && !data ? (
        <Alert
          tone="danger"
          role="alert"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void children.refetch()}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {errorMessage(children.error, t)}
        </Alert>
      ) : !data ? (
        <div aria-busy="true" className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : (
        data.enabled && (
          <>
            {list.length === 0 ? (
              <p className="py-2 text-sm text-text-muted">
                {t("children.admin.none")}
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {list.map((c) =>
                  editing?.id === c.id ? (
                    <li key={c.id} className="flex flex-col gap-1 py-2">
                      <div className="flex min-h-12 items-center gap-3">
                        <ChildMark name={c.name} />
                        <div className="min-w-0 flex-1">
                          <Input
                            ref={editRef}
                            hideLabel
                            label={t("children.admin.renameField", {
                              name: c.name,
                            })}
                            maxLength={60}
                            autoComplete="off"
                            value={editing.text}
                            error={editing.error}
                            onChange={(e) =>
                              setEditing({
                                id: c.id,
                                text: e.target.value,
                              })
                            }
                            onKeyDown={(e) => onEditKey(e, c)}
                          />
                        </div>
                        <div className="flex shrink-0 gap-2 self-start pt-1">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => stopEditing(c.id)}
                          >
                            {t("common.cancel")}
                          </Button>
                          <Button
                            size="sm"
                            loading={rename.isPending}
                            onClick={() => void saveRename(c)}
                          >
                            {t("common.save")}
                          </Button>
                        </div>
                      </div>
                    </li>
                  ) : (
                    <li
                      key={c.id}
                      className="flex min-h-12 items-center gap-3 py-2"
                    >
                      <ChildMark name={c.name} />
                      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                        <span
                          title={c.name}
                          className="truncate text-sm font-medium text-text"
                        >
                          {c.name}
                        </span>
                        <span className="whitespace-nowrap text-xs text-text-muted">
                          {counts(c, t)}
                        </span>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <IconButton
                          ref={(el) => {
                            if (el) renameRefs.current.set(c.id, el);
                            else renameRefs.current.delete(c.id);
                          }}
                          size="sm"
                          label={t("children.admin.rename", { name: c.name })}
                          icon={
                            <Pencil aria-hidden="true" className="h-4 w-4" />
                          }
                          onClick={() => startEditing(c)}
                        />
                        <IconButton
                          size="sm"
                          label={t("children.admin.remove", { name: c.name })}
                          icon={
                            <Trash2 aria-hidden="true" className="h-4 w-4" />
                          }
                          onClick={() => {
                            setRemoveError(null);
                            setRemoving(c);
                          }}
                        />
                      </div>
                    </li>
                  ),
                )}
              </ul>
            )}
            <form
              noValidate
              onSubmit={(e) => void submitAdd(e)}
              className="flex items-end gap-2 border-t border-border pt-4"
            >
              <div className="min-w-0 flex-1">
                <Input
                  ref={addRef}
                  label={t("children.admin.addLabel")}
                  placeholder={t("children.admin.addPlaceholder")}
                  maxLength={60}
                  autoComplete="off"
                  value={name}
                  error={addError}
                  onChange={(e) => {
                    setName(e.target.value);
                    setAddError(undefined);
                  }}
                />
              </div>
              {/* Bottom-aligned with the field, not with its error under it. */}
              <div className={addError ? "mb-[1.375rem]" : undefined}>
                <Button
                  type="submit"
                  variant="secondary"
                  loading={add.isPending}
                  icon={
                    <UserRoundPlus aria-hidden="true" className="h-4 w-4" />
                  }
                >
                  {t("children.admin.add")}
                </Button>
              </div>
            </form>
          </>
        )
      )}
      {shownRefusal && (
        <Alert
          tone="danger"
          role="alert"
          action={
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              <AppLink to="/children" className="link">
                {t("children.admin.openChildren")}
              </AppLink>
              {owning.some((c) => c.accounts > 0) && (
                <AppLink to="/admin/accounts" className="link">
                  {t("children.admin.openAccounts")}
                </AppLink>
              )}
            </span>
          }
        >
          {shownRefusal}
        </Alert>
      )}
      <p id={statusId} role="status" className="sr-only">
        {announced}
      </p>
      <ConfirmDialog
        open={!!removing}
        title={
          removing
            ? t("children.admin.removeTitle", { name: removing.name })
            : ""
        }
        body={removing ? removeBody(removing, t) : ""}
        confirmLabel={t("children.admin.removeConfirm")}
        loading={remove.isPending}
        error={removeError}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setRemoving(null)}
      />
    </section>
  );
}
