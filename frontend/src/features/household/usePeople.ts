import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import { isApiError } from "@/shared/api/errors";
import type { components } from "@/shared/api/schema";

export type Person = components["schemas"]["PersonOut"];
export type PersonAdded = components["schemas"]["PersonAdded"];

const PEOPLE = ["people"] as const;

/** Who can sign in to the household, ordered by username (the server's order). */
export const usePeople = () =>
  useQuery({
    queryKey: PEOPLE,
    queryFn: async () => unwrap(await api.GET("/household/people")),
  });

/**
 * The server's "Wrong password". A missing CSRF token is a 403 `forbidden` as well, so the
 * detail tells the two apart: only a wrong password belongs under the password field.
 */
export const isWrongPassword = (e: unknown): boolean =>
  isApiError(e) && e.status === 403 && e.detail === "Wrong password";

function useInvalidatePeople() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: PEOPLE });
    // The audit log gains the event just written.
    void qc.invalidateQueries({ queryKey: ["audit"] });
  };
}

/** Someone else removed this person already: the list is read again to drop the row. */
function useRefetchIfGone() {
  const qc = useQueryClient();
  return (e: unknown) => {
    if (isApiError(e) && e.status === 404)
      void qc.invalidateQueries({ queryKey: PEOPLE });
  };
}

/**
 * `gcTime: 0` on every people write: a mutation keeps what it sent (your own password) and
 * what came back (a temporary password, shown once) in the app's cache, by default for five
 * minutes after its dialog has gone. Never longer than the dialog here.
 */
const FORGET_SECRETS = { gcTime: 0 } as const;

export function useAddPerson() {
  const invalidate = useInvalidatePeople();
  return useMutation({
    mutationFn: async (body: { username: string; password: string }) =>
      unwrap(await api.POST("/auth/people", { body })),
    onSuccess: invalidate,
    ...FORGET_SECRETS,
  });
}

export function useResetSignIn() {
  const invalidate = useInvalidatePeople();
  const refetchIfGone = useRefetchIfGone();
  return useMutation({
    mutationFn: async ({ id, password }: { id: string; password: string }) =>
      unwrap(
        await api.POST("/auth/people/{person_id}/reset", {
          params: { path: { person_id: id } },
          body: { password },
        }),
      ),
    onSuccess: invalidate,
    onError: refetchIfGone,
    ...FORGET_SECRETS,
  });
}

export function useRemovePerson() {
  const invalidate = useInvalidatePeople();
  const refetchIfGone = useRefetchIfGone();
  return useMutation({
    // A 204: the client's middleware throws on any refusal, so there is nothing to unwrap.
    mutationFn: async ({ id, password }: { id: string; password: string }) => {
      await api.POST("/auth/people/{person_id}/remove", {
        params: { path: { person_id: id } },
        body: { password },
      });
    },
    onSuccess: invalidate,
    onError: refetchIfGone,
    ...FORGET_SECRETS,
  });
}
