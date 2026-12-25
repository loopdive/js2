// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) `poll_oneoff` for one thing: a time, or a file descriptor that takes bytes again. */
import type { Instr } from "../../../wasm/model/instructions.js";
import { i32Const, i64Const } from "../../wasmgc/values/emit-idioms.js";
import { HOST_AREA, storeAt } from "./host-area.js";

export const CLOCK = { realtime: 0, monotonic: 1 } as const;
const EVENT_TYPE = { clock: 0, fdWrite: 2 } as const;

/** `[] -> [i32]`: suspends the program; not zero where the host cannot wait for this. */
const wait = (type: number, details: Instr[], pollOneoff: number): Instr[] => [
  ...storeAt("i64.store", HOST_AREA.subscription, [i64Const(0n)]),
  ...storeAt("i32.store", HOST_AREA.subscription + 8, [i32Const(type)]),
  ...details,
  i32Const(HOST_AREA.subscription),
  i32Const(HOST_AREA.event),
  i32Const(1),
  i32Const(HOST_AREA.word),
  { op: "call", funcIdx: pollOneoff },
  // The error of the event itself.
  i32Const(HOST_AREA.event + 8),
  { op: "i32.load16_u", align: 1, offset: 0 },
  { op: "i32.or" },
];

/** Waits for as many nanoseconds as `duration` leaves, an i64. */
export const waitForTime = (duration: Instr[], pollOneoff: number): Instr[] =>
  wait(
    EVENT_TYPE.clock,
    [
      ...storeAt("i32.store", HOST_AREA.subscription + 16, [i32Const(CLOCK.monotonic)]),
      ...storeAt("i64.store", HOST_AREA.subscription + 24, duration),
      ...storeAt("i64.store", HOST_AREA.subscription + 32, [i64Const(0n)]),
      ...storeAt("i32.store", HOST_AREA.subscription + 40, [i32Const(0)]),
    ],
    pollOneoff,
  );

export const waitForWrite = (descriptor: number, pollOneoff: number): Instr[] =>
  wait(EVENT_TYPE.fdWrite, storeAt("i32.store", HOST_AREA.subscription + 16, [i32Const(descriptor)]), pollOneoff);
