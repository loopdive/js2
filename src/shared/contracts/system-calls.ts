// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9287) What `process` and `node:fs` of a WASI command ask the system: the calls of `wasi_snapshot_preview1` and the
 * memory it shares with its host. The library of `src/stdlib/system` calls each as a function.
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/**
 * The parameters of each call of the host, which answers an error number. `i64 at` is an `i64` that the library hands over
 * as the address where it lies in the shared memory: more than a number of JavaScript holds.
 */
export const HOST_CALL_PARAMETERS = {
  args_get: ["i32", "i32"],
  args_sizes_get: ["i32", "i32"],
  environ_get: ["i32", "i32"],
  environ_sizes_get: ["i32", "i32"],
  fd_close: ["i32"],
  fd_fdstat_get: ["i32", "i32"],
  fd_filestat_get: ["i32", "i32"],
  fd_filestat_set_size: ["i32", "i64"],
  fd_filestat_set_times: ["i32", "i64 at", "i64 at", "i32"],
  fd_pread: ["i32", "i32", "i32", "i64", "i32"],
  fd_prestat_dir_name: ["i32", "i32", "i32"],
  fd_prestat_get: ["i32", "i32"],
  fd_pwrite: ["i32", "i32", "i32", "i64", "i32"],
  fd_read: ["i32", "i32", "i32", "i32"],
  fd_readdir: ["i32", "i32", "i32", "i64 at", "i32"],
  fd_sync: ["i32"],
  fd_write: ["i32", "i32", "i32", "i32"],
  path_create_directory: ["i32", "i32", "i32"],
  path_filestat_get: ["i32", "i32", "i32", "i32", "i32"],
  path_filestat_set_times: ["i32", "i32", "i32", "i32", "i64 at", "i64 at", "i32"],
  path_link: ["i32", "i32", "i32", "i32", "i32", "i32", "i32"],
  path_open: ["i32", "i32", "i32", "i32", "i32", "i64", "i64", "i32", "i32"],
  path_readlink: ["i32", "i32", "i32", "i32", "i32", "i32"],
  path_remove_directory: ["i32", "i32", "i32"],
  path_rename: ["i32", "i32", "i32", "i32", "i32", "i32"],
  path_symlink: ["i32", "i32", "i32", "i32", "i32"],
  path_unlink_file: ["i32", "i32", "i32"],
  poll_oneoff: ["i32", "i32", "i32", "i32"],
  sock_accept: ["i32", "i32", "i32"],
  sock_shutdown: ["i32", "i32"],
  webgpu: ["i32", "i32", "i32"],
} as const;
export type SystemHostCall = keyof typeof HOST_CALL_PARAMETERS;

/** What the host gets for a parameter. */
export const hostParameterType = (parameter: (typeof HOST_CALL_PARAMETERS)[SystemHostCall][number]): "i32" | "i64" =>
  parameter === "i32" ? "i32" : "i64";

/** (#9529) The module a host's call is imported from: WASI has none to a graphics processor, only native programs do. */
export const hostModule = (call: string): string => (call === "webgpu" ? "js2" : "wasi_snapshot_preview1");

export type SystemParameter = "number" | "bytes" | "text";

/**
 * What each function takes; each answers one number. `load` reads a byte of the shared memory and `load_word`
 * four. `store_word` answers nothing of use. (#9485) `load_bytes(array, from, address, count)` fills that part of a Uint8Array from there, and
 * `store_bytes` with the same parameters copies it there. Both stop at the end of the array and answer how many they copied.
 * (#10728) `load_text` and `store_text` do the same with a text, one character for each byte: the low byte of its unit.
 * The text that `load_text` fills is new (`TEXT_CALLS.create`). (#10776) `ascii_length(address, count)` answers how many of
 * the bytes there come before the first that is not ASCII.
 */
const PARAMETERS = {
  ...(Object.fromEntries(
    Object.entries(HOST_CALL_PARAMETERS).map(([name, parameters]) => [name, parameters.map(() => "number")]),
  ) as Record<SystemHostCall, SystemParameter[]>),
  // Private to a command with a statically linked C reactor (operation, address, length).
  reactor: ["number", "number", "number"],
  load: ["number"],
  load_word: ["number"],
  store_word: ["number", "number"],
  load_bytes: ["bytes", "number", "number", "number"],
  store_bytes: ["bytes", "number", "number", "number"],
  load_text: ["text", "number", "number", "number"],
  store_text: ["text", "number", "number", "number"],
  ascii_length: ["number", "number"],
} as const satisfies Record<string, readonly SystemParameter[]>;
type SystemFunction = keyof typeof PARAMETERS;
export type SystemContract = `js.object.system-${SystemFunction}`;

export const systemContract = <Name extends SystemFunction>(name: Name) => `js.object.system-${name}` as const;

/** The parts of these that touch the shared memory: `(data, from, address, count) -> ()`, with the data of an array or a text. */
export const SHARED_MEMORY_COPIES = {
  load_bytes: "shared-memory-to-data",
  store_bytes: "data-to-shared-memory",
  load_text: "shared-memory-to-units",
  store_text: "units-to-shared-memory",
} as const;
export type SharedMemoryCopy = keyof typeof SHARED_MEMORY_COPIES;
export type ByteCopy = Extract<SharedMemoryCopy, `${string}_bytes`>;
export type TextCopy = Extract<SharedMemoryCopy, `${string}_text`>;

const NAMES = Object.keys(PARAMETERS) as SystemFunction[];

export const SYSTEM_CONTRACTS: readonly SystemContract[] = NAMES.map(systemContract);

/** `row` of each function by its name and the types of its parameters, of which `types` has one for each kind. */
const perFunction = <Type, Row>(
  types: Readonly<Record<SystemParameter, Type>>,
  row: (name: SystemFunction, parameters: Type[]) => Row,
): Row[] =>
  NAMES.map((name) =>
    row(
      name,
      PARAMETERS[name].map((kind) => types[kind]),
    ),
  );

/** `row` of each contract. */
export const perSystemContract = <Type, Row>(
  types: Readonly<Record<SystemParameter, Type>>,
  row: (name: SystemFunction, parameters: Type[]) => Row,
): Readonly<Record<SystemContract, Row>> =>
  Object.fromEntries(
    perFunction(types, (name, parameters) => [systemContract(name), row(name, parameters)]),
  ) as unknown as Record<SystemContract, Row>;

/** The contract and the parameters of each function by the name that the IR path lowers as it. */
export const systemFunctions = <Type>(types: Readonly<Record<SystemParameter, Type>>) =>
  perFunction(
    types,
    (name, params) => [VALUE_BRIDGE_PREFIX + name, { contract: systemContract(name), params }] as const,
  );
