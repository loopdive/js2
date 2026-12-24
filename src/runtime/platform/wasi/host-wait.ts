// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) `poll_oneoff` for one thing: a time, or a file descriptor that takes bytes again. */
import type { Instr } from "../../../wasm/model/instructions.js";
import { i32Const, i64Const } from "../../wasmgc/values/emit-idioms.js";
import { HOST_AREA } from "./host-area.js";

export const CLOCK = { realtime: 0, monotonic: 1 } as const;
const EVENT_TYPE = { clock: 0, fdWrite: 2 } as const;

const store = (at: number, value: Instr[], op: "i32.store" | "i64.store"): Instr[] => [
  i32Const(HOST_AREA.subscription + at),
  ...value,
  { op, align: op === "i32.store" ? 2 : 3, offset: 0 },
];

/** `[] -> [i32]`: suspends the program; not zero where the host cannot wait for this. */
const wait = (type: number, details: Instr[], pollOneoff: number): Instr[] => [
  ...store(0, [i64Const(0n)], "i64.store"),
  ...store(8, [i32Const(type)], "i32.store"),
  ...details,
  i32Const(HOST_AREA.subscription),
  i32Const(HOST_AREA.event),
  i32Const(1),
  i32Const(HOST_AREA.word),
  { op: "call", funcIdx: pollOneoff },
  // The error of the event itself; its padding is what the last wait left, never more.
  i32Const(HOST_AREA.event + 8),
  { op: "i32.load16_u", align: 1, offset: 0 },
  { op: "i32.or" },
];

/** Waits for as many nanoseconds as `duration` leaves, an i64. */
export const waitForTime = (duration: Instr[], pollOneoff: number): Instr[] =>
  wait(
    EVENT_TYPE.clock,
    [
      ...store(16, [i32Const(CLOCK.monotonic)], "i32.store"),
      ...store(24, duration, "i64.store"),
      ...store(32, [i64Const(0n)], "i64.store"),
      ...store(40, [i32Const(0)], "i32.store"),
    ],
    pollOneoff,
  );

export const waitForWrite = (descriptor: number, pollOneoff: number): Instr[] =>
  wait(EVENT_TYPE.fdWrite, store(16, [i32Const(descriptor)], "i32.store"), pollOneoff);
