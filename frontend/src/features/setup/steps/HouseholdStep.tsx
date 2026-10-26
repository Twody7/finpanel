import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { HouseholdForm } from "@/features/household/HouseholdForm";
import {
  useAddChild,
  useChildren,
  useRemoveChild,
  useSwitchChildren,
} from "@/features/children/api";
import { ChildMark } from "@/features/children/ChildMark";
import {
  ChildNameField,
  nameError,
  type ChildNameFieldHandle,
} from "@/features/children/ChildNameField";
import { isApiError } from "@/shared/api/errors";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { Skeleton } from "@/shared/ui/Skeleton";
import { Switch } from "@/shared/ui/Switch";
import { WizardActions } from "../WizardActions";

type Props = {
  onDone: () => void;
  onSkip: () => void;
  onFinishLater: () => void;
  /** Never set in practice: the step before Household is the account, which cannot be redone. */
  onBack?: () => void;
};

/** A name on the step's list: `id` once the server has it. */
type Row = { key: number; name: string; id?: string; error?: string };

export function HouseholdStep({
  onDone,
  onSkip,
  onFinishLater,
  onBack,
}: Props) {
  const { t } = useTranslation();
  const children = useChildren({ enabled: true });
  const switching = useSwitchChildren();
  const add = useAddChild();
  const remove = useRemoveChild();
  const [on, setOnState] = useState(false);
  const [rows, setRowsState] = useState<Row[]>([]);
  // Saved names the person took off the list: deleted on Continue.
  const nextKey = useRef(0);
  const field = useRef<ChildNameFieldHandle | null>(null);
  // The refs are the truth `afterSave` reads, kept in step with state at the moment of each
  // change, so it never waits on a render; a retry resumes from them.
  const rowsRef = useRef<Row[]>([]);
  const removedRef = useRef<string[]>([]);
  const onRef = useRef(false);
  // What the server holds, so a retry never repeats a call that went through.
  const serverOn = useRef<boolean | undefined>(undefined);
  // Set by the first edit or save: what the person has done is never replaced by a load.
  const touched = useRef(false);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const [focusAfter, setFocusAfter] = useState<{ to: number | "add" }>();

  const setRows = (fn: (rs: Row[]) => Row[]) => {
    rowsRef.current = fn(rowsRef.current);
    setRowsState(rowsRef.current);
  };
  const setOn = (v: boolean) => {
    touched.current = true;
    onRef.current = v;
    setOnState(v);
  };
  const setRemoved = (fn: (ids: string[]) => string[]) => {
    removedRef.current = fn(removedRef.current);
  };

  useEffect(() => {
    const data = children.data;
    if (!data) return;
    serverOn.current ??= data.enabled;
    // Coming back from Review, the step starts from what was saved: once, and only if the
    // person has not begun (a late load, or our own saves' answers, never rewrite their list).
    if (touched.current) return;
    touched.current = true;
    onRef.current = data.enabled;
    setOnState(data.enabled);
    setRows(() =>
      data.children.map((c) => ({
        key: nextKey.current++,
        name: c.name,
        id: c.id,
      })),
    );
  }, [children.data]);

  useEffect(() => {
    if (!focusAfter) return;
    if (focusAfter.to === "add") field.current?.focus();
    else buttons.current.get(focusAfter.to)?.focus();
    setFocusAfter(undefined);
  }, [focusAfter]);

  const taken = (name: string) =>
    rows.some((r) => r.name.toLowerCase() === name.toLowerCase());

  function addRow(name: string) {
    touched.current = true;
    setRows((rs) => [...rs, { key: nextKey.current++, name }]);
  }

  function removeRow(row: Row) {
    touched.current = true;
    const i = rows.findIndex((r) => r.key === row.key);
    const next = rows[i + 1] ?? rows[i - 1];
    setRows((rs) => rs.filter((r) => r.key !== row.key));
    if (row.id) setRemoved((ids) => [...ids, row.id as string]);
    setFocusAfter({ to: next ? next.key : "add" });
  }

  // A typed name nobody pressed Add for still counts; a refusal stops Continue.
  const beforeSave = async () => {
    touched.current = true;
    return !onRef.current || ((await field.current?.commit()) ?? true);
  };

  /** Deletes the saved names taken off the list; each one done is forgotten. */
  async function deleteRemoved() {
    for (const id of [...removedRef.current]) {
      await remove.mutateAsync(id);
      setRemoved((ids) => ids.filter((x) => x !== id));
    }
  }

  async function afterSave(): Promise<boolean> {
    if (!onRef.current) {
      await deleteRemoved();
      if (serverOn.current) {
        await switching.mutateAsync(false);
        serverOn.current = false;
      }
      return true;
    }
    if (!serverOn.current) {
      await switching.mutateAsync(true);
      serverOn.current = true;
    }
    // Deletes first: a saved name taken off and typed again is a new one, not a clash.
    await deleteRemoved();
    let refused = false;
    for (const row of [...rowsRef.current]) {
      if (row.id) continue;
      try {
        const child = await add.mutateAsync(row.name);
        setRows((rs) =>
          rs.map((r) =>
            r.key === row.key ? { ...r, id: child.id, error: undefined } : r,
          ),
        );
      } catch (err) {
        // The server's "already there" lands on the name; anything else is the form's alert.
        if (!isApiError(err) || err.status !== 409) throw err;
        refused = true;
        setRows((rs) =>
          rs.map((r) =>
            r.key === row.key
              ? { ...r, error: nameError(err, row.name, t) }
              : r,
          ),
        );
      }
    }
    return !refused;
  }

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-lg font-semibold tracking-tight text-text">
        {t("setup.household.title")}
      </h2>
      <HouseholdForm
        submitLabel={t("common.continue")}
        onSaved={onDone}
        beforeSave={beforeSave}
        afterSave={afterSave}
        extra={
          <div className="flex flex-col gap-3 border-t border-border pt-4">
            {children.isPending ? (
              <Skeleton className="h-6 w-11" />
            ) : (
              <>
                {children.isError && (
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
                )}
                <Switch
                  label={t("setup.household.children")}
                  description={t("setup.household.childrenHint")}
                  checked={on}
                  onChange={setOn}
                />
              </>
            )}
            {on && (
              <>
                {rows.length > 0 && (
                  <ul className="flex flex-col divide-y divide-border">
                    {rows.map((r) => (
                      <li key={r.key} className="flex flex-col py-1">
                        <div className="flex min-h-10 items-center gap-3">
                          <ChildMark name={r.name} />
                          <span
                            title={r.name}
                            className="min-w-0 flex-1 truncate text-sm font-medium text-text"
                          >
                            {r.name}
                          </span>
                          <IconButton
                            size="sm"
                            label={t("setup.household.removeChild", {
                              name: r.name,
                            })}
                            aria-describedby={
                              r.error ? `child-err-${r.key}` : undefined
                            }
                            ref={(el) => {
                              if (el) buttons.current.set(r.key, el);
                              else buttons.current.delete(r.key);
                            }}
                            icon={<X aria-hidden="true" className="h-4 w-4" />}
                            onClick={() => removeRow(r)}
                          />
                        </div>
                        {r.error && (
                          <p
                            role="alert"
                            id={`child-err-${r.key}`}
                            className="pb-1 text-xs text-danger"
                          >
                            {r.error}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <ChildNameField
                  standalone
                  validateOnBlur
                  handleRef={field}
                  checkTaken={taken}
                  onAdd={addRow}
                />
              </>
            )}
          </div>
        }
        renderActions={(submit, busy) => (
          <WizardActions
            onBack={onBack}
            onSkip={onSkip}
            onFinishLater={onFinishLater}
            primary={submit}
            busy={busy}
          />
        )}
      />
    </div>
  );
}
