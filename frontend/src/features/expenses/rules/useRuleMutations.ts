import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { RuleIn, RulePatch } from "../api";

export function useRuleMutations() {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["expenses"] });
  return {
    create: useMutation({
      mutationFn: async (body: RuleIn) =>
        unwrap(await api.POST("/rules", { body })),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: RulePatch }) =>
        unwrap(
          await api.PATCH("/rules/{rule_id}", {
            params: { path: { rule_id: id } },
            body: patch,
          }),
        ),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => {
        await api.DELETE("/rules/{rule_id}", {
          params: { path: { rule_id: id } },
        });
      },
      onSuccess: refresh,
    }),
  };
}
