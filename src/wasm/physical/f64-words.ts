// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Access to the two 32-bit words of an f64, with an f64-only ABI so a pure-f64
// leaf function can call it. Each builder returns fresh instructions and
// allocates no module resources.
import type { WasmFunction } from "../model/module-records.js";
import type { PlainInstr } from "../model/neutral-instructions.js";

export type LeafBody = Pick<WasmFunction, "locals" | "body">;

/** The bits of parameter `index`. */
export const bitsOfParam = (index: number): PlainInstr[] => [{ op: "local.get", index }, { op: "i64.reinterpret_f64" }];

/** `(x) ->` the high word of `x` as a signed 32-bit integer, so a set sign bit reads as negative. */
export function buildF64HighWordBody(): LeafBody {
  return {
    locals: [],
    body: [...bitsOfParam(0), { op: "i64.const", value: 32n }, { op: "i64.shr_s" }, { op: "f64.convert_i64_s" }],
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

/** `(x) ->` `x` with its low `bits` bits cleared. */
export function buildF64HighPartBody(bits: number): LeafBody {
  return {
    locals: [],
    body: [
      ...bitsOfParam(0),
      { op: "i64.const", value: -(1n << BigInt(bits)) },
      { op: "i64.and" },
      { op: "f64.reinterpret_i64" },
    ],
  };
}

/** `(x) ->` the double in [1, 2) with the fraction bits of `x`: sign cleared, exponent field of 1. */
export function buildF64SignificandBody(): LeafBody {
  return {
    locals: [],
    body: [
      ...bitsOfParam(0),
      { op: "i64.const", value: 0xfffffffffffffn },
      { op: "i64.and" },
      { op: "i64.const", value: 0x3ff0000000000000n },
      { op: "i64.or" },
      { op: "f64.reinterpret_i64" },
    ],
  };
}

/** `(x) ->` `x` rounded sloppily away from zero to 23 bits: 2^31 is added to its bits, then the low 30 are cleared. */
export function buildF64Outward23Body(): LeafBody {
  return {
    locals: [],
    body: [
      ...bitsOfParam(0),
      { op: "i64.const", value: 0x80000000n },
      { op: "i64.add" },
      { op: "i64.const", value: -0x40000000n },
      { op: "i64.and" },
      { op: "f64.reinterpret_i64" },
    ],
  };
}
