// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The functions of `system-calls.ts` in a command: each hands its numbers to the call of the host. */
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import {
  HOST_CALL_PARAMETERS,
  systemContract,
  type SystemContract,
  type SystemHostCall,
} from "../../../shared/contracts/system-calls.js";
import { i32Const, ifEmpty, localGet } from "../../wasmgc/values/emit-idioms.js";
import { NANOSECONDS } from "./host-time.js";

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

/**
 * (#9503) `[] -> []`, behind `poll_oneoff(subscriptions, events, 2, size)`: where its second subscription alone came to
 * an end, the time limit of `waitFor` in `src/stdlib/system/streams.ts`, `passBy` lets that time pass.
 */
const timePassed = (passBy: Instr[]): Instr[] => {
  const [subscriptions, events, count, size] = [0, 1, 2, 3];
  const load = (
    address: number,
    op: "i32.load" | "i32.load8_u" | "i64.load",
    offset: number,
    align: number,
  ): Instr[] => [localGet(address), { op: "i32.trunc_sat_f64_s" }, { op, align, offset }];
  return [
    localGet(count),
    { op: "f64.const", value: 2 },
    { op: "f64.eq" },
    ...load(size, "i32.load", 0, 2),
    i32Const(1),
    { op: "i32.eq" },
    { op: "i32.and" },
    // The type of the event: zero is a clock.
    ...load(events, "i32.load8_u", 10, 0),
    { op: "i32.eqz" },
    { op: "i32.and" },
    ifEmpty<Instr>([
      ...load(subscriptions, "i64.load", 48 + 24, 3),
      { op: "f64.convert_i64_u" },
      { op: "f64.const", value: NANOSECONDS },
      { op: "f64.div" },
      ...passBy,
    ]),
  ];
};

/** The body of each function; `flushed` hands the printed text over, `passBy` lets time pass where a clock needs it. */
export function systemBodies(
  call: (name: SystemHostCall) => FuncHandle,
  flushed: Instr[],
  passBy?: Instr[],
): ReadonlyMap<SystemContract, Instr[]> {
  const asked = (name: SystemHostCall): Instr[] => [
    ...(AFTER_OUTPUT.has(name) ? flushed : []),
    ...HOST_CALL_PARAMETERS[name].flatMap((type, index): Instr[] => [
      localGet(index),
      { op: `${type}.trunc_sat_f64_s` },
    ]),
    { op: "call", funcIdx: call(name) },
    { op: "f64.convert_i32_u" },
    ...(passBy && name === "poll_oneoff" ? timePassed(passBy) : []),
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
