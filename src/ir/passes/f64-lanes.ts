// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8495, #8599) Two f64 numbers side by side in a Wasm vector. */
import type { Lanes } from "../analysis/side-by-side-loop.js";
import type { IrBinop, IrUnop } from "../core/nodes.js";
import { irVal } from "../core/types.js";

export const V128 = irVal({ kind: "v128" });

export const F64_LANES: Lanes = {
  element: irVal({ kind: "f64" }),
  count: 2,
  operators: new Map<string, IrBinop>([
    ["f64.add", "f64x2.add"],
    ["f64.sub", "f64x2.sub"],
    ["f64.mul", "f64x2.mul"],
    ["f64.div", "f64x2.div"],
  ]),
  functions: new Map<string, IrUnop>([
    ["f64.neg", "f64x2.neg"],
    ["f64.abs", "f64x2.abs"],
    ["f64.sqrt", "f64x2.sqrt"],
    ["math.abs", "f64x2.abs"],
    ["math.sqrt", "f64x2.sqrt"],
  ]),
  splat: "f64x2.splat",
};
