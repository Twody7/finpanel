import { useEffect, useState, type ReactNode } from "react";

/**
 * Shows its children only once they have been wanted for `ms`: a loading placeholder for a
 * slow answer, with no flash for a fast one. Unmounting resets the wait.
 */
export function Delayed({
  ms = 150,
  children,
}: {
  ms?: number;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(id);
  }, [ms]);
  return shown ? children : null;
}
