import type {
  EverydayCash,
  Plan,
  PlanAccount,
  PlanCurrent,
  PlanSettings,
} from "./api";

// Money stays a decimal string, as the API sends it. Invented names only.

export function planFixture(overrides: Partial<Plan> = {}): Plan {
  return {
    month: "2026-10",
    status: "waiting",
    configured: true,
    plannable: true,
    currency: "EUR",
    rounding_step: "none",
    shares_total: "100.00",
    incomes: [
      {
        rule_id: "r-salary",
        label: "Salary",
        named: true,
        rule_amount: null,
        category_id: "c-pay",
        estimate: "2000.00",
        months: 3,
        amount: "2000.00",
        overridden: false,
        arrived: false,
        arrived_amount: null,
        counted_as_estimate: true,
      },
    ],
    bills: [
      {
        rule_id: "r-power",
        label: "Power",
        named: true,
        rule_amount: null,
        category_id: "c-power",
        estimate: "60.00",
        months: 6,
        amount: "60.00",
        overridden: false,
        included: true,
        paid: false,
        paid_amount: null,
      },
    ],
    one_offs: [],
    balances: [
      {
        account_id: "a-joint",
        display_name: "Joint",
        balance: "3000.00",
        buffer: "100.00",
      },
    ],
    breakdown: {
      everyday_total: "3000.00",
      bills_to_come: "60.00",
      one_offs_total: "0.00",
      buffers_total: "100.00",
      incomes_expected: "2000.00",
      available: "4840.00",
      short: "0.00",
      remainder: "0.00",
    },
    transfers: [
      {
        id: null,
        account_id: "a-saving",
        display_name: "Saving",
        role: "savings",
        kind: "bank",
        share: "50.00",
        amount: "2420.00",
        state: "todo",
        matched: null,
        can_record_balance: false,
      },
      {
        id: null,
        account_id: "a-broker",
        display_name: "Broker",
        role: "investing",
        kind: "bank",
        share: "25.00",
        amount: "1210.00",
        state: "todo",
        matched: null,
        can_record_balance: false,
      },
      {
        id: null,
        account_id: "a-crypto",
        display_name: "Crypto",
        role: "investing",
        kind: "manual",
        share: "25.00",
        amount: "1210.00",
        state: "todo",
        matched: null,
        can_record_balance: false,
      },
    ],
    can_reopen: false,
    confirmed_at: null,
    previous_open: null,
    close: {
      closable: false,
      closed_at: null,
      open_unsorted: 0,
      open_transfers: 0,
      spent: null,
      income: null,
      net: null,
      changes: [],
      changed: false,
    },
    ...overrides,
  };
}

export function settingsFixture(
  overrides: Partial<PlanSettings> = {},
): PlanSettings {
  return {
    currency: "EUR",
    accounts: [
      {
        account_id: "a-joint",
        display_name: "Joint",
        kind: "bank",
        currency: "EUR",
        eligible: true,
        balance: "3000.00",
        role: "everyday",
        buffer: "100.0000",
        share: null,
        match_text: null,
      },
      {
        account_id: "a-saving",
        display_name: "Saving",
        kind: "bank",
        currency: "EUR",
        eligible: true,
        balance: "500.00",
        role: "savings",
        buffer: null,
        share: "50.00",
        match_text: null,
      },
      {
        account_id: "a-broker",
        display_name: "Broker",
        kind: "bank",
        currency: "EUR",
        eligible: true,
        balance: "800.00",
        role: "investing",
        buffer: null,
        share: "25.00",
        match_text: null,
      },
      {
        account_id: "a-crypto",
        display_name: "Crypto",
        kind: "manual",
        currency: "EUR",
        eligible: true,
        balance: "300.00",
        role: "investing",
        buffer: null,
        share: "25.00",
        match_text: "CRYPTO X",
      },
      {
        account_id: "a-travel",
        display_name: "Travel",
        kind: "bank",
        currency: "USD",
        eligible: false,
        balance: "120.00",
        role: null,
        buffer: null,
        share: null,
        match_text: null,
      },
    ],
    shares_total: "100.00",
    rounding_step: "none",
    expectations: [
      {
        rule_id: "r-salary",
        label: "Salary",
        named: true,
        rule_amount: null,
        kind: "income",
        category_id: "c-pay",
        estimate: "2000.00",
        months: 3,
      },
      {
        rule_id: "r-power",
        label: "Power",
        named: true,
        rule_amount: null,
        kind: "bill",
        category_id: "c-power",
        estimate: "60.00",
        months: 6,
      },
    ],
    ...overrides,
  };
}

export function currentFixture(
  overrides: Partial<PlanCurrent> = {},
): PlanCurrent {
  return {
    month: "2026-10",
    configured: true,
    status: "ready",
    available: "4840.00",
    short: "0.00",
    transfers_done: 0,
    transfers_total: 0,
    previous_open: null,
    ...overrides,
  };
}

export function planAccountFixture(
  overrides: Partial<PlanAccount> = {},
): PlanAccount {
  return {
    account_id: "a-new",
    display_name: "New account",
    kind: "manual",
    currency: "EUR",
    eligible: true,
    balance: "0.00",
    role: null,
    buffer: null,
    share: null,
    match_text: null,
    ...overrides,
  };
}

export function everydayFixture(
  overrides: Partial<EverydayCash> = {},
): EverydayCash {
  return {
    currency: "EUR",
    accounts: 1,
    account_ids: ["a1"],
    total: "1000.0000",
    buffers: "100.0000",
    after_buffers: "900.0000",
    ...overrides,
  };
}
