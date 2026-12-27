// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { irVal } from "../src/ir/nodes.js";
import {
  IR_VEC_ELEM_SET_PREFIX,
  IR_VEC_NEW_SIZED_PREFIX,
  irVecElemSetSymbol,
  irVecNewSizedSymbol,
  parseIrVectorRuntimeElement,
} from "../src/ir/vector-runtime.js";

describe("#3521 post-pass prepared-component dependency evidence", () => {
  it("keeps logical vector helper identities independent of physical type indices", () => {
    const f64 = irVal({ kind: "f64" });
    const i32 = irVal({ kind: "i32" });
    expect(irVecElemSetSymbol(f64)).toBe("__ir_vec_elem_set_f64");
    expect(irVecNewSizedSymbol(f64)).toBe("__ir_vec_new_sized_f64");
    expect(irVecElemSetSymbol(i32)).toBe("__ir_vec_elem_set_i32");
    expect(parseIrVectorRuntimeElement("__ir_vec_elem_set_f64", IR_VEC_ELEM_SET_PREFIX)).toEqual({ kind: "f64" });
    expect(parseIrVectorRuntimeElement("__ir_vec_new_sized_i32", IR_VEC_NEW_SIZED_PREFIX)).toEqual({ kind: "i32" });
    expect(parseIrVectorRuntimeElement("__ir_vec_elem_set_17", IR_VEC_ELEM_SET_PREFIX)).toBeNull();
  });
});
