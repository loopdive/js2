// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it } from "vitest";
import { WasmEncoder } from "../src/emit/encoder.js";
import { type EmitValidationCtx, setValidationCtx } from "../src/emit/index-validation.js";
import { encodeInstr } from "./helpers/encode-instruction.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import type { LoweredInstr } from "../src/wasm/model/neutral-instructions.js";
import { GC_FORMS, gcInstruction } from "../src/wasm/physical/neutral-to-gc.js";

function bytesOf(instr: LoweredInstr): number[] {
  const encoder = new WasmEncoder();
  encodeInstr(instr, encoder);
  return [...encoder.finish()];
}

const limits: EmitValidationCtx = {
  numFuncs: 1,
  numTypes: 1,
  numGlobals: 1,
  numTags: 1,
  numTables: 1,
  numMemories: 0,
  flatTypes: [{ kind: "struct", name: "pair", fields: [{ name: "first", type: { kind: "i32" }, mutable: true }] }],
  where: "function 'f'",
  maxLocals: 1,
};

describe("#9977 operands from a table", () => {
  afterEach(() => setValidationCtx(null));

  it("writes the operands in the order of the format", () => {
    expect(bytesOf({ op: "i32.load", align: 2, offset: 300 })).toEqual([0x28, 2, 0xac, 2]);
    expect(bytesOf({ op: "array.copy", dstTypeIdx: 3, srcTypeIdx: 4 })).toEqual([0xfb, 17, 3, 4]);
    expect(bytesOf({ op: "call_indirect", typeIdx: 5, tableIdx: 0 })).toEqual([0x11, 5, 0]);
  });

  it("writes a heap type with its sign, and a type index without", () => {
    expect(bytesOf({ op: "ref.null", typeIdx: 64 })).toEqual([0xd0, 0xc0, 0]);
    expect(bytesOf({ op: "ref.null", typeIdx: -18 })).toEqual([0xd0, 0x6e]);
    expect(bytesOf({ op: "array.get", typeIdx: 64 })).toEqual([0xfb, 11, 64]);
  });

  it("does not write the marks of the optimizer", () => {
    expect(bytesOf({ op: "return", properTail: true })).toEqual([0x0f]);
    expect(bytesOf({ op: "local.set", index: 1, nativeInvocationResult: true })).toEqual([0x21, 1]);
  });

  it.each<[Instr, RegExp]>([
    [{ op: "local.tee", index: 1 }, /local \(local\.tee\) index out of range — 1/],
    [{ op: "call", funcIdx: 1 }, /function index out of range — 1/],
    [{ op: "global.get", index: -1 }, /global index out of range — -1/],
    [{ op: "struct.get", typeIdx: 0, fieldIdx: 1 }, /struct field index .* \(struct\.get on type 0\)/],
    [{ op: "ref.cast", typeIdx: -1 }, /heap type index out of range — -1/],
    [{ op: "call_ref", typeIdx: 0 }, /type 0 is not a function signature/],
    [{ op: "throw", tagIdx: 1 }, /exception tag index out of range — 1/],
  ])("rejects %o", (instr, message) => {
    setValidationCtx({ ...limits });
    expect(() => bytesOf(instr)).toThrow(message);
  });
});

describe("#9986 object operations", () => {
  const fields = { type: 5, field: 6, length: 7, to: 8, from: 9, function: 3 };

  it.each([...GC_FORMS.keys()])("writes %s as its GC form", (op) => {
    const operation = { op, ...fields } as unknown as LoweredInstr;
    const gc = gcInstruction(operation);
    expect(gc.op).not.toBe(op);
    expect(bytesOf(operation)).toEqual(bytesOf(gc));
  });

  it("takes each field from its place", () => {
    expect(bytesOf({ op: "record.get", type: 5, field: 6 })).toEqual([0xfb, 2, 5, 6]);
    expect(bytesOf({ op: "sequence.copy", to: 8, from: 9 })).toEqual([0xfb, 17, 8, 9]);
    expect(bytesOf({ op: "sequence.new_fixed", type: 5, length: 7 })).toEqual([0xfb, 8, 5, 7]);
    expect(bytesOf({ op: "object.null" })).toEqual([0xd0, 0x6e]);
    expect(bytesOf({ op: "object.as", type: 5, nullable: true })).toEqual([0xfb, 23, 5]);
  });

  it("finds the record of a field that is out of range", () => {
    setValidationCtx({ ...limits });
    expect(() => bytesOf({ op: "record.get", type: 0, field: 1 })).toThrow(/struct field index .* on type 0/);
  });

  it("refuses a scan that is not written out", () => {
    expect(() => bytesOf({ op: "sequence.scan", scan: "equal", type: 5, body: [] })).toThrow(/a scan has no GC form/);
  });
});
