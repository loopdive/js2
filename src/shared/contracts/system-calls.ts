// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9287) What `process` and `node:fs` of a WASI command ask the system: the calls of `wasi_snapshot_preview1` and the
 * memory it shares with its host. The library of `src/stdlib/system` calls each as a function of numbers.
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/** The parameters of each call of the host, which answers an error number. */
export const HOST_CALL_PARAMETERS = {
  args_get: ["i32", "i32"],
  args_sizes_get: ["i32", "i32"],
  environ_get: ["i32", "i32"],
  environ_sizes_get: ["i32", "i32"],
  fd_close: ["i32"],
  fd_prestat_dir_name: ["i32", "i32", "i32"],
  fd_prestat_get: ["i32", "i32"],
  fd_read: ["i32", "i32", "i32", "i32"],
  fd_write: ["i32", "i32", "i32", "i32"],
  path_filestat_get: ["i32", "i32", "i32", "i32", "i32"],
  path_open: ["i32", "i32", "i32", "i32", "i32", "i64", "i64", "i32", "i32"],
  poll_oneoff: ["i32", "i32", "i32", "i32"],
  webgpu: ["i32", "i32", "i32"],
} as const;
export type SystemHostCall = keyof typeof HOST_CALL_PARAMETERS;

/** (#9380) The module a host's call is imported from: WASI has none to a graphics processor, only native programs do. */
export const hostModule = (call: string): string => (call === "webgpu" ? "js2" : "wasi_snapshot_preview1");

/** How many numbers each function takes. Each answers one: `load` a byte of the shared memory, `load_word` four, `store` and `store_word` nothing of use. */
const ARITIES = {
  ...(Object.fromEntries(
    Object.entries(HOST_CALL_PARAMETERS).map(([name, parameters]) => [name, parameters.length]),
  ) as Record<SystemHostCall, number>),
  load: 1,
  load_word: 1,
  store: 2,
  store_word: 2,
} as const;
type SystemFunction = keyof typeof ARITIES;
export type SystemContract = `js.object.system-${SystemFunction}`;

export const systemContract = <Name extends SystemFunction>(name: Name) => `js.object.system-${name}` as const;

const NAMES = Object.keys(ARITIES) as SystemFunction[];

export const SYSTEM_CONTRACTS: readonly SystemContract[] = NAMES.map(systemContract);

/** `row` of each contract by its number of arguments. */
export const perSystemContract = <Row>(
  row: (contract: SystemContract, arity: number) => Row,
): Readonly<Record<SystemContract, Row>> =>
  Object.fromEntries(
    NAMES.map((name) => [systemContract(name), row(systemContract(name), ARITIES[name])]),
  ) as unknown as Record<SystemContract, Row>;

/** The contract that the IR path calls in place of a function of this name. */
export const SYSTEM_FUNCTIONS: Readonly<Record<string, string>> = Object.fromEntries(
  NAMES.map((name) => [`${VALUE_BRIDGE_PREFIX}${name}`, systemContract(name)]),
);
