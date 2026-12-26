// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The functions of `system-calls.ts` in a command: each hands its numbers to the call of the host. */
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import {
  HOST_CALL_PARAMETERS,
  systemContract,
  type SystemContract,
  type SystemHostCall,
} from "../../../shared/contracts/system-calls.js";
import { localGet } from "../../wasmgc/values/emit-idioms.js";

/** The module that a WASI host provides its functions in. */
export const WASI = "wasi_snapshot_preview1";

/** The calls that a reader of the output sees the effect of, or that may wait for one: the text so far goes first. */
const AFTER_OUTPUT: ReadonlySet<SystemHostCall> = new Set(["fd_read", "fd_write", "poll_oneoff"]);

export const SYSTEM_HOST_CALLS = Object.keys(HOST_CALL_PARAMETERS) as SystemHostCall[];

/** The calls as the module imports them. */
export const SYSTEM_SIGNATURES = Object.fromEntries(
  SYSTEM_HOST_CALLS.map((name) => {
    const params = HOST_CALL_PARAMETERS[name].map((kind): ValType => ({ kind }));
    return [name, { params, results: [{ kind: "i32" }] }];
  }),
) as Readonly<Record<SystemHostCall, { readonly params: ValType[]; readonly results: ValType[] }>>;

/** The body of each function; `flushed` hands the printed text over. */
export function systemBodies(
  call: (name: SystemHostCall) => FuncHandle,
  flushed: Instr[],
): ReadonlyMap<SystemContract, Instr[]> {
  const asked = (name: SystemHostCall): Instr[] => [
    ...(AFTER_OUTPUT.has(name) ? flushed : []),
    ...HOST_CALL_PARAMETERS[name].flatMap((type, index): Instr[] => [
      localGet(index),
      { op: `${type}.trunc_sat_f64_s` },
    ]),
    { op: "call", funcIdx: call(name) },
    { op: "f64.convert_i32_u" },
  ];
  const address: Instr[] = [localGet(0), { op: "i32.trunc_sat_f64_s" }];
  const loaded = (op: "i32.load8_u" | "i32.load"): Instr[] => [
    ...address,
    { op, align: 0, offset: 0 },
    { op: "f64.convert_i32_u" },
  ];
  const stored = (op: "i32.store8" | "i32.store"): Instr[] => [
    ...address,
    localGet(1),
    { op: "i32.trunc_sat_f64_u" },
    { op, align: 0, offset: 0 },
    { op: "f64.const", value: 0 },
  ];
  return new Map<SystemContract, Instr[]>([
    ...SYSTEM_HOST_CALLS.map((name) => [systemContract(name), asked(name)] as const),
    [systemContract("load"), loaded("i32.load8_u")],
    [systemContract("load_word"), loaded("i32.load")],
    [systemContract("store"), stored("i32.store8")],
    [systemContract("store_word"), stored("i32.store")],
  ]);
}
