// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Access to the two 32-bit words of an f64, with an f64-only ABI so a pure-f64
// leaf function can call it. Each builder returns fresh instructions and
// allocates no module resources.
import type { Instr } from "../model/instructions.js";
import type { WasmFunction } from "../model/module-records.js";

type LeafBody = Pick<WasmFunction, "locals" | "body">;

const bitsOfParam = (index: number): Instr[] => [{ op: "local.get", index }, { op: "i64.reinterpret_f64" }];

/** `(x) ->` the high word of `x` as a signed 32-bit integer, so a set sign bit reads as negative. */
export function buildF64HighWordBody(): LeafBody {
  return {
    locals: [],
    body: [...bitsOfParam(0), { op: "i64.const", value: 32n }, { op: "i64.shr_s" }, { op: "f64.convert_i64_s" }],
  };
}

/** `(x) ->` the low word of `x` as an unsigned 32-bit integer. */
export function buildF64LowWordBody(): LeafBody {
  return {
    locals: [],
    body: [...bitsOfParam(0), { op: "i64.const", value: 0xffffffffn }, { op: "i64.and" }, { op: "f64.convert_i64_s" }],
  };
}

/**
 * `(hi, lo) ->` the f64 with those words. `hi` may be given signed or unsigned
 * (the shift discards everything above bit 31); `lo` must be in [0, 2^32).
 */
export function buildF64FromWordsBody(): LeafBody {
  return {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "i64.trunc_sat_f64_s" },
      { op: "i64.const", value: 32n },
      { op: "i64.shl" },
      { op: "local.get", index: 1 },
      { op: "i64.trunc_sat_f64_s" },
      { op: "i64.or" },
      { op: "f64.reinterpret_i64" },
    ],
  };
}
