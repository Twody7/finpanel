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
  const [on, setOn] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  // Saved names the person took off the list: deleted on Continue.
  const [removed, setRemoved] = useState<string[]>([]);
  const [filled, setFilled] = useState(false);
  const nextKey = useRef(0);
  const field = useRef<ChildNameFieldHandle | null>(null);
  // What the server holds now, kept here so a retry never repeats a call that went through.
  const serverOn = useRef<boolean | undefined>(undefined);
  // `afterSave` runs after the household's PATCH, so it reads these, not a stale closure.
  const latest = useRef<Row[]>([]);
  const latestRemoved = useRef<string[]>([]);
  latest.current = rows;
  latestRemoved.current = removed;

  // Coming back from Review, the step starts from what was saved. Once: later refetches
  // (our own saves) never rewrite what the person is editing.
  useEffect(() => {
    if (filled || !children.data) return;
    setFilled(true);
    serverOn.current = children.data.enabled;
    setOn(children.data.enabled);
    setRows(
      children.data.children.map((c) => ({
        key: nextKey.current++,
        name: c.name,
        id: c.id,
      })),
    );
  }, [filled, children.data]);

  const taken = (name: string) =>
    rows.some((r) => r.name.toLowerCase() === name.toLowerCase());

  function addRow(name: string) {
    setRows((rs) => [...rs, { key: nextKey.current++, name }]);
  }

  function removeRow(row: Row) {
    setRows((rs) => rs.filter((r) => r.key !== row.key));
    if (row.id) setRemoved((ids) => [...ids, row.id as string]);
  }

  // A typed name nobody pressed Add for still counts; a refusal stops Continue.
  const beforeSave = () => !on || (field.current?.commit() ?? true);

  async function afterSave(): Promise<boolean> {
    if (!on) {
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
    let refused = false;
    for (const row of latest.current) {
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
    for (const id of latestRemoved.current) {
      await remove.mutateAsync(id);
      setRemoved((ids) => ids.filter((x) => x !== id));
      latestRemoved.current = latestRemoved.current.filter((x) => x !== id);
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
                            icon={<X aria-hidden="true" className="h-4 w-4" />}
                            onClick={() => removeRow(r)}
                          />
                        </div>
                        {r.error && (
                          <p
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
        renderActions={(submit) => (
          <WizardActions
            onBack={onBack}
            onSkip={onSkip}
            onFinishLater={onFinishLater}
            primary={submit}
          />
        )}
      />
    </div>
  );
}
