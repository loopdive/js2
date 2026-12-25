// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4365) The Test262 host's private entries for its agents (`tests/test262-agent-runtime.js`), names no program binds.
 * The host runs every agent of a program in its one realm, as generators, so their waits are the realm's waiter list and
 * time is its clock (`dynamic-agent-waiters.ts`). (#9225) A program that names `cannotBlock` is an agent whose
 * [[CanBlock]] is false, the test262 flag `CanBlockIsFalse`.
 */
export const AGENT_ENTRIES = Object.freeze({
  clock: "__js2wasm_agent_clock",
  woken: "__js2wasm_agent_woken",
  scheduler: "__js2wasm_agent_scheduler",
  cannotBlock: "__js2wasm_agent_cannot_block",
} as const);
export const AGENT_ENTRY_NAMES: ReadonlySet<string> = new Set(Object.values(AGENT_ENTRIES));
