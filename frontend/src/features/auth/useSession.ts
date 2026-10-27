import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { closeGuideOnSignOut } from "@/app/guideSignOut";
import { api, setCsrfToken, unwrap } from "@/shared/api/client";
import { isApiError } from "@/shared/api/errors";

export type SessionInfo = {
  user: {
    id: string;
    username: string;
    totp_enabled: boolean;
    setup_completed: boolean;
  };
  csrf_token: string;
};

export function useSession() {
  return useQuery({
    queryKey: ["session"],
    queryFn: async (): Promise<SessionInfo | null> => {
      try {
        const s = unwrap(await api.GET("/auth/session"));
        setCsrfToken(s.csrf_token);
        return s;
      } catch (e) {
        if (isApiError(e) && e.status === 401) {
          setCsrfToken(null);
          return null;
        }
        throw e;
      }
    },
    staleTime: 60_000,
  });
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
function refetchSession(qc: QueryClient) {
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
