/** A placeholder block while data loads. Decorative: the region it sits in says "loading". */
export function Skeleton({ className = "h-4" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`block animate-pulse rounded bg-surface-subtle ${className}`}
    />
  );
}
