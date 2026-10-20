import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { backupKeys } from "@/features/backup/useBackup";

export type GdriveStatus = components["schemas"]["GdriveStatusOut"];
export type ConnectStart = components["schemas"]["ConnectOut"];
export type PollResult = components["schemas"]["PollOut"];

export const gdriveKeys = { status: ["gdrive-status"] as const };
export const DEFAULT_FOLDER = "finpanel backups";

export const useGdriveStatus = () =>
  useQuery({
    queryKey: gdriveKeys.status,
    queryFn: async () =>
      unwrap(await api.GET("/integrations/google-drive/status")),
  });

export const useStartConnect = () =>
  useMutation({
    mutationFn: async (folder_name: string) =>
      unwrap(
        await api.POST("/integrations/google-drive/connect", {
          body: { folder_name },
        }),
      ),
  });

/** One poll; on "connected" the card and the Backups tab show it at once. */
export function usePollConnect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      unwrap(await api.POST("/integrations/google-drive/connect/poll")),
    onSuccess: (r) => {
      if (r.state !== "connected") return;
      qc.setQueryData(gdriveKeys.status, r.status);
      void qc.invalidateQueries({ queryKey: backupKeys.status });
    },
  });
}

export function useDisconnect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/integrations/google-drive");
    },
    // Disconnected is known the moment the DELETE succeeds, whether or not the re-read
    // below gets through: the card must not keep showing a connection that is gone.
    onSuccess: () =>
      qc.setQueryData<GdriveStatus>(gdriveKeys.status, (old) =>
        old
          ? {
              ...old,
              connected: false,
              email: null,
              folder_name: null,
              folder_url: null,
              connected_at: null,
            }
          : old,
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: gdriveKeys.status });
      void qc.invalidateQueries({ queryKey: backupKeys.status });
    },
  });
}
