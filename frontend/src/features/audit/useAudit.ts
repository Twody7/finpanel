import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type AuditEntry = components["schemas"]["AuditOut"];

export type AuditParams = {
  action?: string;
  actor?: string;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
};

export const useAudit = (params: AuditParams) =>
  useQuery({
    queryKey: ["audit", params],
    queryFn: async () =>
      unwrap(await api.GET("/audit", { params: { query: params } })),
  });
