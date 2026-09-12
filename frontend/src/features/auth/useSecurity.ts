import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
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

export function useChangePassword() {
  const qc = useQueryClient();
  return useMutation({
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

export function useTotpEnrol() {
  return useMutation({
    mutationFn: async () => unwrap(await api.POST("/auth/totp/enroll")),
  });
}

export function useTotpConfirm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (code: string) =>
      unwrap(await api.POST("/auth/totp/confirm", { body: { code } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["session"] }),
  });
}

export function useTotpDisable() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (password: string) => {
      await api.POST("/auth/totp/disable", { body: { password } });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["session"] }),
  });
}
