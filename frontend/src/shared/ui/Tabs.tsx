type Tab = { key: string; label: string };
type Props = { tabs: Tab[]; value: string; onChange: (key: string) => void };

export function Tabs({ tabs, value, onChange }: Props) {
  return (
    <div role="tablist" className="flex gap-1 border-b border-text-muted/20">
      {tabs.map((t) => {
        const selected = t.key === value;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(t.key)}
            className={`px-3 py-2 text-sm font-medium ${
              selected
                ? "border-b-2 border-accent text-text"
                : "text-text-muted hover:text-text"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
