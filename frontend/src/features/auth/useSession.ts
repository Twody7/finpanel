import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

export function useSetupStatus() {
  return useQuery({
    queryKey: ["setup-status"],
    queryFn: async () => unwrap(await api.GET("/setup/status")),
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { username: string; password: string }) =>
      unwrap(await api.POST("/auth/login", { body })),
    // Returning the promise makes mutateAsync wait for the session refetch, so callers can
    // navigate knowing the guard already sees the new session (no bounce back to /login).
    onSuccess: async (r) => {
      if (r.status === "ok")
        await qc.invalidateQueries({ queryKey: ["session"] });
    },
  });
}

export function useTotpLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (code: string) =>
      unwrap(await api.POST("/auth/totp", { body: { code } })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["session"] });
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
      qc.setQueryData(["session"], null);
    },
  });
}
