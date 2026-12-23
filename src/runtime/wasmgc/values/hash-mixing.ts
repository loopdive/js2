// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8482) The multiplicative steps the hashes of a keyed collection's keys share. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** The i64 on the stack times 2^64 divided by the golden ratio: every bit counts in all the higher ones. */
export const scaleWide: NeutralInstr[] = [{ op: "i64.const", value: -0x61c8864680b583ebn }, { op: "i64.mul" }];
/** The i64 on the stack as an i32 that depends on all its bits. */
export const foldWide: NeutralInstr[] = [
  ...scaleWide,
  { op: "i64.const", value: 32n },
  { op: "i64.shr_u" },
  { op: "i32.wrap_i64" },
];
