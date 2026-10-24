import { createContext, useContext } from "react";

/** Whose holdings a page shows: a child's, by id and name. */
export type Owner = { id: string; name: string };

/**
 * The owner the Investments components act for: absent on the household's page, a child on
 * theirs. The page sets it once; every dialog reads it (titles, entries, Undo, History).
 */
export const OwnerContext = createContext<Owner | undefined>(undefined);

export const useOwner = () => useContext(OwnerContext);
