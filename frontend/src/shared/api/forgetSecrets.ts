/**
 * Spread into a mutation that sends or receives a secret (a password, a temporary password, a
 * 2FA secret, recovery codes). A mutation keeps what it sent and what came back in the app's
 * cache, by default for five minutes after nothing watches it any more; `gcTime: 0` drops it
 * as soon as its form or dialog has gone. A form that stays on screen after the write also
 * calls the mutation's `reset()`, which lets it go.
 */
export const FORGET_SECRETS = { gcTime: 0 } as const;
