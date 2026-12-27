// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** The locals of a scanned decimal, `sign · mant · 10^(expSign·exp + intDrop − fracCount)`, with its text's span. */
export interface ScannedDecimalLocals {
  readonly data: number;
  /** Where the digits start, after the sign; `end` is after the last character the scan took. */
  readonly start: number;
  readonly end: number;
  readonly sign: number;
  readonly mant: number;
  readonly fracCount: number;
  readonly intDrop: number;
  readonly exp: number;
  readonly expSign: number;
  /** Scratch: i32, f64, and the f64 that receives the number. */
  readonly texp: number;
  readonly pow: number;
  readonly result: number;
}
/** Leaves the number of a scanned decimal in its `result` local. */
export type DecimalScale = (locals: ScannedDecimalLocals) => NeutralInstr[];
