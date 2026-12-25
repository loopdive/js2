// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) The memory a program shares with its WASI host. On linear memory its objects start behind it. */
import type { Instr } from "../../../wasm/model/instructions.js";
import { FIRST_ADDRESS } from "../../../shared/contracts/linear-memory-layout.js";
import { i32Const } from "../../wasmgc/values/emit-idioms.js";

const VECTOR_BYTES = 8;
const WORD_BYTES = 8;
const SUBSCRIPTION_BYTES = 48;
const EVENT_BYTES = 32;
/** A chunk of output: more in one call saves no measurable time, less costs calls. */
const CHUNK_BYTES = 1 << 12;

/** (#9287) Room for the arguments and the environment, and for a chunk of a file, in the one page a command begins with. */
const SYSTEM_BYTES = 0xc000;

const vector = FIRST_ADDRESS;
const word = vector + VECTOR_BYTES;
const subscription = word + WORD_BYTES;
const event = subscription + SUBSCRIPTION_BYTES;
const bytes = event + EVENT_BYTES;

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
  bytesEnd: bytes + CHUNK_BYTES,
  /** What the library of `src/stdlib/system` shares with the host. */
  system: bytes + CHUNK_BYTES,
  end: bytes + CHUNK_BYTES + SYSTEM_BYTES,
} as const;

/** Writes what `value` leaves to `address`. */
export const storeAt = (op: "i32.store" | "i64.store", address: number, value: Instr[]): Instr[] => [
  i32Const(address),
  ...value,
  { op, align: op === "i32.store" ? 2 : 3, offset: 0 },
];
