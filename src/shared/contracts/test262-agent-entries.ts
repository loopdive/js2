// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4365) The Test262 host's private entries for its agents (`tests/test262-agent-runtime.js`), names no program binds.
 * The host runs every agent of a program in its one realm, as generators, so their waits are the realm's waiter list and
 * time is its clock (`dynamic-agent-waiters.ts`).
 */
export const AGENT_ENTRIES = Object.freeze({
  clock: "__js2wasm_agent_clock",
  woken: "__js2wasm_agent_woken",
  scheduler: "__js2wasm_agent_scheduler",
} as const);
