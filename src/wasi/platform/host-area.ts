// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) The memory a program shares with its WASI host. On linear memory its objects start behind it. */
import type { Instr } from "../../wasm/model/instructions.js";
import { FIRST_ADDRESS } from "../../shared/contracts/linear-memory-layout.js";
import { i32Const } from "../../runtime/wasmgc/values/emit-idioms.js";

const VECTOR_BYTES = 8;
const WORD_BYTES = 8;
const SUBSCRIPTION_BYTES = 48;
const EVENT_BYTES = 32;
/** A chunk of output: more in one call saves no measurable time, less costs calls. */
const CHUNK_BYTES = 1 << 12;

const vector = FIRST_ADDRESS;
const word = vector + VECTOR_BYTES;
const subscription = word + WORD_BYTES;
const event = subscription + SUBSCRIPTION_BYTES;
const bytes = event + EVENT_BYTES;
const end = bytes + CHUNK_BYTES;
const system = { start: end, size: 0x100 + 0x10000 };
/** As many sockets as a server waits for in one call of the host. */
const WAITS = 8192;

export const HOST_AREA = {
  /** The `iovec` of the one buffer a call writes: its address, then its length. */
  vector,
  /** Where a call leaves its one answer, up to 8 bytes. */
  word,
  /** What a wait is for, and what ended it. */
  subscription,
  event,
  /** The text on its way out. */
  bytes,
  end,
  /**
   * (#9287) What the library of `src/wasi/stdlib/system` shares with the host: its words, and as many bytes as a pipe holds.
   * Only programs with the library have it.
   */
  system,
  /** (#10735) The subscriptions that stay between two waits, and behind them the events. Only programs that wait have it. */
  waits: { start: system.start + system.size, size: WAITS * (SUBSCRIPTION_BYTES + EVENT_BYTES), most: WAITS },
} as const;

/** Writes what `value` leaves to `address`. */
export const storeAt = (op: "i32.store" | "i64.store", address: number, value: Instr[]): Instr[] => [
  i32Const(address),
  ...value,
  { op, align: op === "i32.store" ? 2 : 3, offset: 0 },
];
