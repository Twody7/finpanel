import { describe, expect, it, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { http, HttpResponse, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { useSession, type SessionInfo } from "@/features/auth/useSession";
import {
  resetPendingTours,
  useMarkTourSeen,
  useSetToursOff,
  useToursState,
} from "./api";

function session(tours?: { seen: string[]; off: boolean }) {
  return {
    user: {
      id: "u1",
      username: "ana",
      totp_enabled: true,
      setup_completed: true,
      ...(tours ? { tours } : {}),
    },
    csrf_token: "tok",
  };
}

function setup(tours?: { seen: string[]; off: boolean }) {
  server.use(
    http.get("/api/v1/auth/session", () => HttpResponse.json(session(tours))),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <TestProviders queryClient={queryClient}>{children}</TestProviders>
  );
  const hook = renderHook(
    () => {
      const loaded = useSession().data !== undefined;
      return {
        loaded,
        state: useToursState(),
        mark: useMarkTourSeen(),
        setOff: useSetToursOff(),
      };
    },
    { wrapper },
  );
  return { ...hook, queryClient };
}

beforeEach(() => resetPendingTours());

describe("tours state", () => {
  it("markSeen updates the session at once", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.put("/api/v1/auth/tours/:tourId", async () => {
        await gate;
        return HttpResponse.json({ seen: ["welcome"], off: false });
      }),
    );
    const { result, queryClient } = setup({ seen: [], off: false });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.mark("welcome"));
    // The cache holds it before the PUT answers; the render follows on the next tick.
    expect(
      queryClient.getQueryData<SessionInfo>(["session"])?.user.tours?.seen,
    ).toContain("welcome");
    await waitFor(() => expect(result.current.state.seen).toContain("welcome"));
    release();
  });

  it("a failed mark is kept and retried", async () => {
    const puts: string[] = [];
    let failFirst = true;
    server.use(
      http.put("/api/v1/auth/tours/:tourId", ({ params }) => {
        puts.push(String(params.tourId));
        if (failFirst) {
          failFirst = false;
          return new HttpResponse(null, { status: 500 });
        }
        return HttpResponse.json({ seen: [], off: false });
      }),
    );
    const { result } = setup({ seen: [], off: false });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.mark("dashboard"));
    await waitFor(() => expect(puts).toEqual(["dashboard"]));
    expect(result.current.state.seen).toContain("dashboard");
    act(() => result.current.mark("expenses"));
    await waitFor(() => expect(puts).toHaveLength(3));
    expect(puts.slice(1).sort()).toEqual(["dashboard", "expenses"]);
    expect(result.current.state.seen).toEqual(
      expect.arrayContaining(["dashboard", "expenses"]),
    );
  });

  it("setOff(true) sets off", async () => {
    let body: unknown = null;
    server.use(
      http.put("/api/v1/auth/tours", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ seen: [], off: true });
      }),
    );
    const { result } = setup({ seen: [], off: false });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.setOff(true));
    await waitFor(() => expect(result.current.state.off).toBe(true));
    await waitFor(() => expect(body).toEqual({ off: true }));
  });

  it("one person's failed mark is not carried to the next person", async () => {
    const puts: string[] = [];
    server.use(
      http.put("/api/v1/auth/tours/:tourId", ({ params }) => {
        puts.push(String(params.tourId));
        return puts.length === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json({ seen: [], off: false });
      }),
    );
    const { result, queryClient } = setup({ seen: [], off: false });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.mark("dashboard"));
    await waitFor(() => expect(puts).toEqual(["dashboard"]));
    act(() => {
      queryClient.setQueryData(["session"], {
        ...session({ seen: [], off: false }),
        user: { ...session().user, id: "u2", tours: { seen: [], off: false } },
      });
    });
    await waitFor(() => expect(result.current.state.seen).toEqual([]));
    act(() => result.current.mark("expenses"));
    await waitFor(() => expect(puts).toEqual(["dashboard", "expenses"]));
    await waitFor(() =>
      expect(result.current.state.seen).toEqual(["expenses"]),
    );
  });

  it("sessions without tours read as off, none seen", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await waitFor(() =>
      expect(result.current.state).toEqual({ seen: [], off: true }),
    );
  });
});
