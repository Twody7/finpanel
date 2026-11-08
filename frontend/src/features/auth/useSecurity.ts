import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import { FORGET_SECRETS } from "@/shared/api/forgetSecrets";
import type { components } from "@/shared/api/schema";

export type Session = components["schemas"]["SessionOut"];

export const useSessions = () =>
  useQuery({
    queryKey: ["sessions"],
    queryFn: async () => unwrap(await api.GET("/auth/sessions")),
  });

export function useRevokeSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string) => {
      await api.DELETE("/auth/sessions/{session_id}", {
        params: { path: { session_id: sessionId } },
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

/** Sends the current (or temporary) password and the new one: kept no longer than its form. */
export function useChangePassword() {
  const qc = useQueryClient();
  return useMutation({
    ...FORGET_SECRETS,
    mutationFn: async (body: {
      current_password: string;
      new_password: string;
    }) => {
      await api.POST("/auth/password", { body });
    },
    // The server revokes every other session as part of the change; without this the table
    // keeps listing devices that were signed out seconds ago.
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

/** A new pending secret. With 2FA already on (Set up again) the password goes too; an empty
 *  one is never sent (the server answers 422 to it), so a first setup sends no body. Both the
 *  password and the secret that comes back are kept no longer than the QR code's screen. */
export function useTotpEnrol() {
  return useMutation({
    ...FORGET_SECRETS,
    mutationFn: async (password?: string) =>
      unwrap(
        await api.POST(
          "/auth/totp/enroll",
          password ? { body: { password } } : {},
        ),
      ),
  });
}

/** Returns the recovery codes: kept no longer than their screen. */
export function useTotpConfirm() {
  const qc = useQueryClient();
  return useMutation({
    ...FORGET_SECRETS,
    mutationFn: async (code: string) =>
      unwrap(await api.POST("/auth/totp/confirm", { body: { code } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["session"] }),
  });
}
