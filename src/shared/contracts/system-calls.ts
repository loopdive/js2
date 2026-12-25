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
} as const;
export type SystemHostCall = keyof typeof HOST_CALL_PARAMETERS;

type SystemParameter = "number" | "bytes";

/**
 * What each function takes; each answers one number. `load` reads a byte of the shared memory, and `store` answers
 * nothing of use. (#9485) `load_bytes(array, from, address, count)` fills that part of a Uint8Array from there, and
 * `store_bytes` with the same parameters copies it there. The array has all of the part.
 */
const PARAMETERS = {
  ...(Object.fromEntries(
    Object.entries(HOST_CALL_PARAMETERS).map(([name, parameters]) => [name, parameters.map(() => "number")]),
  ) as Record<SystemHostCall, SystemParameter[]>),
  load: ["number"],
  store: ["number", "number"],
  load_bytes: ["bytes", "number", "number", "number"],
  store_bytes: ["bytes", "number", "number", "number"],
} as const satisfies Record<string, readonly SystemParameter[]>;
type SystemFunction = keyof typeof PARAMETERS;
export type SystemContract = `js.object.system-${SystemFunction}`;

export const systemContract = <Name extends SystemFunction>(name: Name) => `js.object.system-${name}` as const;

/** The parts of the two that touch the shared memory: `(data, from, address, count) -> ()`, with an array's own data. */
export const SHARED_MEMORY_COPIES = {
  load_bytes: "shared-memory-to-data",
  store_bytes: "data-to-shared-memory",
} as const;

const NAMES = Object.keys(PARAMETERS) as SystemFunction[];

export const SYSTEM_CONTRACTS: readonly SystemContract[] = NAMES.map(systemContract);

/** `row` of each contract by the types of its parameters, of which `types` has one for each kind. */
export const perSystemContract = <Type, Row>(
  types: Readonly<Record<SystemParameter, Type>>,
  row: (contract: SystemContract, parameters: Type[]) => Row,
): Readonly<Record<SystemContract, Row>> =>
  Object.fromEntries(
    NAMES.map((name) => [
      systemContract(name),
      row(
        systemContract(name),
        PARAMETERS[name].map((kind) => types[kind]),
      ),
    ]),
  ) as unknown as Record<SystemContract, Row>;

/** The name of the function that the IR path lowers as this contract. */
export const systemFunction = (contract: SystemContract): string =>
  VALUE_BRIDGE_PREFIX + contract.slice(systemContract("" as SystemFunction).length);
