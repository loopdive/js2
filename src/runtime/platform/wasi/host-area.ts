// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) The memory a program shares with its WASI host. On linear memory its objects start behind it. */
import { FIRST_ADDRESS } from "../../../shared/contracts/linear-memory-layout.js";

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
  end: bytes + CHUNK_BYTES,
} as const;
