import {
  useImperativeHandle,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import { UserRoundPlus } from "lucide-react";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";

type T = ReturnType<typeof useTranslation>["t"];

/** A taken name is the server's 409; anything else is said as it comes. */
export const nameError = (err: unknown, name: string, t: T) =>
  isApiError(err) && err.status === 409
    ? t("children.admin.errors.nameTaken", { name })
    : errorMessage(err, t);

/** What a host can ask of the field: add whatever is typed, or take focus. */
export type ChildNameFieldHandle = {
  /** Adds a typed name (validated like Add, and awaited). False when it was refused: the error shows. */
  commit: () => Promise<boolean>;
  focus: () => void;
};

type Props = {
  /** Adds the name. A rejection shows under the field. */
  onAdd: (name: string) => Promise<void> | void;
  /** The name is already on the list (checked trimmed, case-insensitively by the host). */
  checkTaken?: (name: string) => boolean;
  /** Inside another `<form>` (the setup step): a `div`, Enter handled here. */
  standalone?: boolean;
  /** Checks a typed duplicate and an empty name when leaving a field that holds text. */
  validateOnBlur?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  handleRef?: MutableRefObject<ChildNameFieldHandle | null>;
};

/** The "Add a child" field, shared by Admin's Children's savings and the setup's Household step. */
export function ChildNameField({
  onAdd,
  checkTaken,
  standalone,
  validateOnBlur,
  inputRef,
  handleRef,
}: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const own = useRef<HTMLInputElement | null>(null);

  const setRefs = (el: HTMLInputElement | null) => {
    own.current = el;
    if (typeof inputRef === "function") inputRef(el);
    else if (inputRef) (inputRef as MutableRefObject<typeof el>).current = el;
  };

  function problem(typed: string): string | undefined {
    if (!typed) return t("children.admin.errors.nameEmpty");
    if (checkTaken?.(typed))
      return t("children.admin.errors.nameTaken", { name: typed });
    return undefined;
  }

  async function add(): Promise<boolean> {
    const typed = name.trim();
    const bad = problem(typed);
    if (bad) {
      setError(bad);
      own.current?.focus();
      return false;
    }
    setError(undefined);
    setPending(true);
    try {
      await onAdd(typed);
      setName("");
      own.current?.focus();
      return true;
    } catch (err) {
      setError(nameError(err, typed, t));
      own.current?.focus();
      return false;
    } finally {
      setPending(false);
    }
  }

  useImperativeHandle(
    handleRef as Ref<ChildNameFieldHandle> | undefined,
    () => ({
      commit: async () => {
        const typed = name.trim();
        if (!typed) return true;
        const bad = problem(typed);
        if (bad) {
          setError(bad);
          own.current?.focus();
          return false;
        }
        try {
          await onAdd(typed);
        } catch (err) {
          setError(nameError(err, typed, t));
          own.current?.focus();
          return false;
        }
        setName("");
        setError(undefined);
        return true;
      },
      focus: () => own.current?.focus(),
    }),
  );

  const input = (
    <div className="min-w-0 flex-1">
      <Input
        ref={setRefs}
        label={t("children.admin.addLabel")}
        placeholder={t("children.admin.addPlaceholder")}
        maxLength={60}
        autoComplete="off"
        value={name}
        error={error}
        onChange={(e) => {
          setName(e.target.value);
          setError(undefined);
        }}
        onBlur={() => {
          const typed = name.trim();
          if (validateOnBlur && typed) setError(problem(typed));
        }}
        onKeyDown={
          standalone
            ? (e: KeyboardEvent<HTMLInputElement>) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void add();
                }
              }
            : undefined
        }
      />
    </div>
  );
  const button = (
    // Bottom-aligned with the field, not with its error under it.
    <div className={error ? "mb-[1.375rem]" : undefined}>
      <Button
        type={standalone ? "button" : "submit"}
        variant="secondary"
        loading={pending}
        onClick={standalone ? () => void add() : undefined}
        icon={<UserRoundPlus aria-hidden="true" className="h-4 w-4" />}
      >
        {t("children.admin.add")}
      </Button>
    </div>
  );
  const cls = "flex items-end gap-2 border-t border-border pt-4";
  return standalone ? (
    <div className={cls}>
      {input}
      {button}
    </div>
  ) : (
    <form
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void add();
      }}
      className={cls}
    >
      {input}
      {button}
    </form>
  );
}
