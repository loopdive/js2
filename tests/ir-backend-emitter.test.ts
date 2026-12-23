// #1713 — BackendEmitter seam: golden-Instr identity guard.
//
// The refactor moves WasmGC op emission out of `src/ir/lower.ts`'s inline
// switch and behind the `NeutralEmitter` trait. The zero-delta contract is
// that each emitter method pushes the BYTE-IDENTICAL `Instr` the inline code
// used to push. These tests assert the exact object literal each routed
// primitive emits, so any drift from the audited source line fails loudly
// (this is the "golden-Instr snapshot" the #1713 spec section 7 recommends).
//
// They are pure unit tests of the emitter (no Wasm instantiation), so they
// stay fast and isolate the seam from unrelated IR-pipeline state.

import { describe, expect, it } from "vitest";

import { NeutralEmitter } from "../src/ir/backend/neutral-emitter.js";
import type { IrClosureLowering, IrRefCellLowering, IrVecLowering } from "../src/ir/backend/handles.js";
import type { Instr } from "../src/ir/types.js";
import type { LoweredInstr } from "../src/wasm/model/neutral-instructions.js";

const emitter = new NeutralEmitter();

// A representative vec layout. The exact indices are arbitrary — the test
// asserts the emitter threads them through unchanged into the same op shapes
// the inline lower.ts code produced.
const vec: IrVecLowering = {
  vecStructTypeIdx: 7,
  lengthFieldIdx: 0,
  dataFieldIdx: 1,
  arrayTypeIdx: 4,
  elementValType: { kind: "f64" },
};

describe("#1713 NeutralEmitter — vec group byte-identity", () => {
  it("emitVecLen → record.get $length (no f64.convert; caller owns that)", () => {
    const out: LoweredInstr[] = [];
    emitter.emitVecLen(vec, out);
    expect(out).toEqual([{ op: "record.get", type: 7, field: 0 }]);
  });

  it("emitVecDataPtr → record.get $data", () => {
    const out: LoweredInstr[] = [];
    emitter.emitVecDataPtr(vec, out);
    expect(out).toEqual([{ op: "record.get", type: 7, field: 1 }]);
  });

  it("emitElemGet → sequence.get $arr", () => {
    const out: LoweredInstr[] = [];
    emitter.emitElemGet(vec, out);
    expect(out).toEqual([{ op: "sequence.get", type: 4 }]);
  });
});

describe("#1713 NeutralEmitter — pass-through group byte-identity", () => {
  it("emitConst delegates to the shared const lowering (f64.const)", () => {
    const out: LoweredInstr[] = [];
    emitter.emitConst(
      {
        kind: "const",
        result: null,
        resultType: { kind: "val", val: { kind: "f64" } },
        value: { kind: "f64", value: 3.5 },
      },
      "f",
      out,
    );
    expect(out).toEqual([{ op: "f64.const", value: 3.5 }]);
  });

  it("emitBinary / emitUnary push the bare op", () => {
    const b: LoweredInstr[] = [];
    emitter.emitBinary("f64.add", b);
    expect(b).toEqual([{ op: "f64.add" }]);
    const u: LoweredInstr[] = [];
    emitter.emitUnary("i32.eqz", u);
    expect(u).toEqual([{ op: "i32.eqz" }]);
  });

  it("local / global get-set-tee carry the index unchanged", () => {
    const out: LoweredInstr[] = [];
    emitter.emitLocalGet(2, out);
    emitter.emitLocalSet(3, out);
    emitter.emitLocalTee(4, out);
    emitter.emitGlobalGet(5, out);
    emitter.emitGlobalSet(6, out);
    expect(out).toEqual([
      { op: "local.get", index: 2 },
      { op: "local.set", index: 3 },
      { op: "local.tee", index: 4 },
      { op: "global.get", index: 5 },
      { op: "global.set", index: 6 },
    ]);
  });

  it("drop / select / return / unreachable are bare ops", () => {
    const out: LoweredInstr[] = [];
    emitter.emitDrop(out);
    emitter.emitSelect(out);
    emitter.emitReturn(out);
    emitter.emitUnreachable(out);
    expect(out).toEqual([{ op: "drop" }, { op: "select" }, { op: "return" }, { op: "unreachable" }]);
  });

  it("emitIf nests then/else under a structured if", () => {
    const out: LoweredInstr[] = [];
    const then: LoweredInstr[] = [{ op: "f64.const", value: 1 }];
    const els: LoweredInstr[] = [{ op: "f64.const", value: 2 }];
    emitter.emitIf({ kind: "empty" }, then, els, out);
    expect(out).toEqual([{ op: "if", blockType: { kind: "empty" }, then, else: els }]);
  });

  it("emitBr / emitBrIf carry the depth unchanged", () => {
    const out: LoweredInstr[] = [];
    emitter.emitBr(0, out);
    emitter.emitBrIf(1, out);
    expect(out).toEqual([
      { op: "br", depth: 0 },
      { op: "br_if", depth: 1 },
    ]);
  });
});

describe("#2953 NeutralEmitter — ref-cell family byte-identity", () => {
  // A representative ref-cell layout: a 1-field mutable struct { value: T }.
  // The exact indices are arbitrary — the test asserts the emitter threads them
  // through unchanged into the same struct.new/get/set shapes the inline
  // refcell.new/get/set arms of lower.ts produced.
  const cell: IrRefCellLowering = { typeIdx: 11, fieldIdx: 0 };

  it("emitRefCellNew → record.new $cell (value already on the stack)", () => {
    const out: LoweredInstr[] = [];
    emitter.emitRefCellNew(cell, out);
    expect(out).toEqual([{ op: "record.new", type: 11 }]);
  });

  it("emitRefCellGet → record.get $cell $value", () => {
    const out: LoweredInstr[] = [];
    emitter.emitRefCellGet(cell, out);
    expect(out).toEqual([{ op: "record.get", type: 11, field: 0 }]);
  });

  it("emitRefCellSet → record.set $cell $value", () => {
    const out: LoweredInstr[] = [];
    emitter.emitRefCellSet(cell, out);
    expect(out).toEqual([{ op: "record.set", type: 11, field: 0 }]);
  });
});

describe("#2953 NeutralEmitter — closure family byte-identity", () => {
  const closure: IrClosureLowering = {
    structTypeIdx: 17,
    funcFieldIdx: 0,
    capFieldIdx: (index) => index + 1,
    funcTypeIdx: 29,
  };

  it("emitClosureNew → record.new $closure (function and captures already on the stack)", () => {
    const out: LoweredInstr[] = [];
    emitter.emitClosureNew(closure, 2, out);
    expect(out).toEqual([{ op: "record.new", type: 17 }]);
  });

  it("emitClosureFuncGet → record.get $closure $func", () => {
    const out: LoweredInstr[] = [];
    emitter.emitClosureFuncGet(closure, out);
    expect(out).toEqual([{ op: "record.get", type: 17, field: 0 }]);
  });

  it("emitCaptureGet maps the capture position through the layout", () => {
    const out: LoweredInstr[] = [];
    emitter.emitCaptureGet(closure, 2, out);
    expect(out).toEqual([{ op: "record.get", type: 17, field: 3 }]);
  });
});

describe("#2953 NeutralEmitter — function-reference family byte-identity", () => {
  it("emitFuncRef → function.value $lifted", () => {
    const out: LoweredInstr[] = [];
    emitter.emitFuncRef(23, out);
    expect(out).toEqual([{ op: "function.value", function: 23 }]);
  });
});

describe("#2953 NeutralEmitter — Promise aggregate family byte-identity", () => {
  it("emitPromiseNew → record.new $Promise", () => {
    const out: LoweredInstr[] = [];
    emitter.emitPromiseNew(43, out);
    expect(out).toEqual([{ op: "value.null" }, { op: "i32.const", value: 0 }, { op: "record.new", type: 43 }]);
  });

  it("emitPromiseStateGet → record.get $Promise $state", () => {
    const out: LoweredInstr[] = [];
    emitter.emitPromiseStateGet(43, out);
    expect(out).toEqual([{ op: "record.get", type: 43, field: 0 }]);
  });

  it("emitPromiseValueGet → record.get $Promise $value", () => {
    const out: LoweredInstr[] = [];
    emitter.emitPromiseValueGet(43, out);
    expect(out).toEqual([{ op: "record.get", type: 43, field: 1 }]);
  });
});

describe("#2953 NeutralEmitter — ref-coercion/null family byte-identity", () => {
  it("emitNull selects the canonical nullable-ref and externref ops", () => {
    const out: LoweredInstr[] = [];
    emitter.emitNull({ kind: "val", val: { kind: "ref_null", typeIdx: 31 } }, out);
    emitter.emitNull({ kind: "val", val: { kind: "externref" } }, out);
    expect(out).toEqual([{ op: "object.null", type: 31 }, { op: "value.null" }]);
  });

  it("emitToExternref re-tags the anyref subtype", () => {
    const out: LoweredInstr[] = [];
    emitter.emitToExternref(out);
    expect(out).toEqual([{ op: "value.from_object" }]);
  });

  it("emitDowncast narrows a reference without an externref conversion", () => {
    const out: LoweredInstr[] = [];
    emitter.emitDowncast({ typeIdx: 37 }, out);
    expect(out).toEqual([{ op: "object.as", type: 37 }]);
  });

  it("emitFromExternref converts then narrows in canonical order", () => {
    const out: LoweredInstr[] = [];
    emitter.emitFromExternref({ typeIdx: 41 }, out);
    expect(out).toEqual([{ op: "value.to_object" }, { op: "object.as", type: 41 }]);
  });

  it("emitConst routes typed null materialization through emitNull", () => {
    const out: LoweredInstr[] = [];
    emitter.emitConst(
      {
        kind: "const",
        result: null,
        resultType: { kind: "val", val: { kind: "externref" } },
        value: { kind: "null", ty: { kind: "val", val: { kind: "externref" } } },
      },
      "f",
      out,
    );
    expect(out).toEqual([{ op: "value.null" }]);
  });
});
