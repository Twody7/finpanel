import { useEffect } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { closeGuideOnSignOut } from "@/app/guideSignOut";
import { api, setCsrfToken, unwrap } from "@/shared/api/client";
import { isApiError } from "@/shared/api/errors";
import type { ToursState } from "@/app/tours/types";

export type SessionInfo = {
  user: {
    id: string;
    username: string;
    totp_enabled: boolean;
    setup_completed: boolean;
    /** Signed in with a temporary password, still to be replaced. */
    must_change_password?: boolean;
    /** Guided tours: which were seen, and whether they are off. Absent on an older api. */
    tours?: ToursState;
  };
  csrf_token: string;
};

/** Sign-in is not finished: a temporary password to replace, or no 2FA yet. Such a session
 *  reaches only the sign-in routes; everything else answers 403 sign-in-unfinished. */
export const mustFinishSignIn = (user: SessionInfo["user"]): boolean =>
  !!user.must_change_password || !user.totp_enabled;

/** Set when the session ended because a first sign-in ran past its 7 days; read by the guard
 *  to land on sign-in with the note saying so, cleared by the next sign-in. */
const SIGN_IN_EXPIRED = ["sign-in-expired"] as const;

export const signInExpired = (qc: QueryClient): boolean =>
  qc.getQueryData<boolean>(SIGN_IN_EXPIRED) === true;

export function useSession() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["session"],
    queryFn: async (): Promise<SessionInfo | null> => {
      try {
        const s = unwrap(await api.GET("/auth/session"));
        setCsrfToken(s.csrf_token);
        return s;
      } catch (e) {
        if (isApiError(e) && e.status === 401) {
          if (e.type === "sign-in-expired") {
            qc.setQueryData(SIGN_IN_EXPIRED, true);
            // The session itself is still open on the server: end it, so the next visitor
            // starts from sign-in. Best effort: the guard leaves for sign-in either way.
            await api.POST("/auth/logout").catch(() => undefined);
          }
          setCsrfToken(null);
          return null;
        }
        throw e;
      }
    },
    staleTime: 60_000,
  });
}

/** A 403 sign-in-unfinished, a 401 sign-in-expired, or a 401 session-ended (the server
 *  signed this browser out, after too many wrong passwords asked again): the session decides
 *  what shows next. */
export const endsSignIn = (e: unknown): boolean =>
  isApiError(e) &&
  ((e.status === 403 && e.type === "sign-in-unfinished") ||
    (e.status === 401 &&
      (e.type === "sign-in-expired" || e.type === "session-ended")));

/**
 * Reads the session again whenever any other call says sign-in isn't finished (someone reset
 * it mid-use) or ran out of time: the session then decides what shows, the first sign-in's
 * screens or sign-in, never an error page.
 */
export function useSignInWatch() {
  const qc = useQueryClient();
  useEffect(() => {
    const offQueries = qc.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.query.queryKey[0] !== "session" &&
        endsSignIn(event.action.error)
      )
        void refetchSession(qc);
    });
    const offMutations = qc.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        endsSignIn(event.action.error)
      )
        void refetchSession(qc);
    });
    return () => {
      offQueries();
      offMutations();
    };
  }, [qc]);
}

/**
 * The query failed with nothing to show: the first read of the page, not a background refetch
 * of a session already loaded (that one keeps the page as it is and is tried again later).
 * Still true while it is tried again: TanStack puts a query with no data back to "pending"
 * for the retry, which would otherwise flash the page behind for the length of the request.
 */
export function failedToLoad(q: {
  isError: boolean;
  isFetching: boolean;
  errorUpdateCount: number;
  data: unknown;
}): boolean {
  return (
    q.data === undefined &&
    (q.isError || (q.isFetching && q.errorUpdateCount > 0))
  );
}

export function useSetupStatus() {
  return useQuery({
    queryKey: ["setup-status"],
    queryFn: async () => unwrap(await api.GET("/setup/status")),
  });
}

/** Refetch the session even when no component observes it (see useLogin). */
export function refetchSession(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: ["session"], refetchType: "all" });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { username: string; password: string }) =>
      unwrap(await api.POST("/auth/login", { body })),
    // Returning the promise makes mutateAsync wait for the session refetch, so callers can
    // navigate knowing the guard already sees the new session (no bounce back to /login).
    // refetchType "all": on /login nothing observes the session query, and the default
    // ("active") would leave the cached "no session" in place and resolve immediately.
    onSuccess: async (r) => {
      qc.removeQueries({ queryKey: SIGN_IN_EXPIRED });
      if (r.status === "ok") await refetchSession(qc);
    },
  });
}

export function useTotpLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (code: string) =>
      unwrap(await api.POST("/auth/totp", { body: { code } })),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: SIGN_IN_EXPIRED });
      await refetchSession(qc);
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.POST("/auth/logout");
    },
    onSettled: () => {
      setCsrfToken(null);
      closeGuideOnSignOut();
      qc.setQueryData(["session"], null);
    },
  });
}
