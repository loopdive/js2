// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) What a WASI host answers to the questions about time of `src/shared/contracts/host-time.ts`. */
import type { Instr, LocalDef } from "../../wasm/model/instructions.js";
import {
  i32Const,
  i64Const,
  ifEmpty,
  localGet,
  localSet,
  whileLoopInstrs,
} from "../../runtime/wasmgc/values/emit-idioms.js";
import { HOST_AREA } from "./host-area.js";
import { CLOCK, waitForTime } from "./host-wait.js";
import type { StillTime } from "../../runtime/platform/still-time.js";

export const NANOSECONDS = 1e6;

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

/** `[] -> [f64]`: the milliseconds since the epoch. */
export const hostTime = (clockTimeGet: number): Instr[] => read(CLOCK.realtime, clockTimeGet);

/** The body of `CLOCK_NOW`: a time value is a whole number. */
export const clockNowBody = (clockTimeGet: number): Instr[] => [...hostTime(clockTimeGet), { op: "f64.floor" }];

/** The body of `AGENT_NOW`. */
export const agentNowBody = (clockTimeGet: number): Instr[] => read(CLOCK.monotonic, clockTimeGet);

/** `[] -> [i64]`: the nanoseconds in the `milliseconds` of a wait. */
const nanosecondsIn = (milliseconds: Instr[]): Instr[] => [
  ...milliseconds,
  { op: "f64.const", value: NANOSECONDS },
  { op: "f64.mul" },
  { op: "f64.ceil" },
  { op: "i64.trunc_sat_f64_s" },
];

/** (#9503) The code of `AGENT_WAIT` where the clock stands still: a host that cannot wait lets the time pass at once. */
export const stillWait = (time: StillTime, pollOneoff: number, beforeWait: Instr[]) =>
  time.wait((milliseconds) => [...beforeWait, ...waitForTime(nanosecondsIn(milliseconds), pollOneoff), { op: "drop" }]);

/** The body of `AGENT_WAIT`: `beforeWait` runs before the host suspends the program. */
export function agentWaitBody(
  callees: { clockTimeGet: number; pollOneoff: number },
  beforeWait: Instr[],
): { locals: LocalDef[]; body: Instr[] } {
  const [deadline, now] = [1, 2];
  const remaining = nanosecondsIn([localGet(deadline), localGet(now), { op: "f64.sub" }]);
  return {
    locals: [{ name: "now", type: { kind: "f64" } }],
    body: [
      ...whileLoopInstrs<Instr>([
        ...agentNowBody(callees.clockTimeGet),
        localSet(now),
        localGet(now),
        localGet(deadline),
        { op: "f64.ge" },
        { op: "br_if", depth: 1 },
        ...beforeWait,
        ...waitForTime(remaining, callees.pollOneoff),
        // A host that cannot wait lets the time pass at once.
        ifEmpty<Instr>([localGet(deadline), { op: "return" }]),
      ]),
      localGet(now),
    ],
  };
}
