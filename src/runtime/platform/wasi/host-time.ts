// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) What a WASI host answers to the questions about time of `src/shared/contracts/host-time.ts`. */
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { i32Const, i64Const, ifEmpty, localGet, localSet, whileLoopInstrs } from "../../wasmgc/values/emit-idioms.js";
import { HOST_AREA } from "./host-area.js";

const CLOCK = { realtime: 0, monotonic: 1 } as const;
const NANOSECONDS = 1e6;
/** The one `subscription` of a wait and the `event` that ends it lie where the text to write does: it is written by then. */
const SUBSCRIPTION = HOST_AREA.bytes;
const SUBSCRIPTION_BYTES = 48;
const EVENT = SUBSCRIPTION + SUBSCRIPTION_BYTES;

/** `[] -> [f64]`: the milliseconds the clock shows. */
const read = (clock: number, clockTimeGet: number): Instr[] => [
  i32Const(clock),
  i64Const(1n),
  i32Const(HOST_AREA.word),
  { op: "call", funcIdx: clockTimeGet },
  { op: "drop" },
  i32Const(HOST_AREA.word),
  { op: "i64.load", align: 3, offset: 0 },
  { op: "f64.convert_i64_u" },
  { op: "f64.const", value: NANOSECONDS },
  { op: "f64.div" },
];

/** The body of `CLOCK_NOW`: a time value is a whole number. */
export const clockNowBody = (clockTimeGet: number): Instr[] => [
  ...read(CLOCK.realtime, clockTimeGet),
  { op: "f64.floor" },
];

/** The body of `AGENT_WAIT`: `beforeWait` runs before the host suspends the program. */
export function agentWaitBody(
  callees: { clockTimeGet: number; pollOneoff: number },
  beforeWait: Instr[],
): { locals: LocalDef[]; body: Instr[] } {
  const [recorded, deadline, now] = [0, 1, 2];
  const store = (at: number, value: Instr, op: "i32.store" | "i64.store"): Instr[] => [
    i32Const(SUBSCRIPTION + at),
    value,
    { op, align: op === "i32.store" ? 2 : 3, offset: 0 },
  ];
  return {
    locals: [{ name: "now", type: { kind: "f64" } }],
    body: [
      ...read(CLOCK.monotonic, callees.clockTimeGet),
      localSet(now),
      // Nothing to wait for: the question was only what time it is.
      localGet(deadline),
      localGet(recorded),
      { op: "f64.gt" },
      ifEmpty<Instr>([
        ...beforeWait,
        ...whileLoopInstrs<Instr>([
          localGet(now),
          localGet(deadline),
          { op: "f64.ge" },
          { op: "br_if", depth: 1 },
          ...store(0, i64Const(0n), "i64.store"),
          ...store(8, i32Const(0), "i32.store"),
          ...store(16, i32Const(CLOCK.monotonic), "i32.store"),
          i32Const(SUBSCRIPTION + 24),
          localGet(deadline),
          localGet(now),
          { op: "f64.sub" },
          { op: "f64.const", value: NANOSECONDS },
          { op: "f64.mul" },
          { op: "f64.ceil" },
          { op: "i64.trunc_sat_f64_s" },
          { op: "i64.store", align: 3, offset: 0 },
          ...store(32, i64Const(0n), "i64.store"),
          ...store(40, i32Const(0), "i32.store"),
          i32Const(SUBSCRIPTION),
          i32Const(EVENT),
          i32Const(1),
          i32Const(HOST_AREA.word),
          { op: "call", funcIdx: callees.pollOneoff },
          // A host that cannot wait lets the time pass at once.
          ifEmpty<Instr>([localGet(deadline), { op: "return" }]),
          ...read(CLOCK.monotonic, callees.clockTimeGet),
          localSet(now),
        ]),
      ]),
      localGet(now),
    ],
  };
}
