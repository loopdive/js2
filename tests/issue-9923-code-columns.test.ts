// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { opNumber } from "../src/wasm/physical/operation-numbers.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compactReadPositions } from "../src/backend/wasmgc/program/compact-record-reads.js";
import type { RecordLayout } from "../src/backend/wasmgc/program/compact-record-storage.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import {
  callersOf,
  codeRows,
  contains,
  forgetCode,
  holdersOf,
  holding,
  localsWritten,
  mayContain,
  rowsOf,
  seek,
  sharedIn,
  siteAt,
  valuesIn,
} from "../src/wasm/physical/code-columns.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";

const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
const branch = (then: NeutralInstr[], other?: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "empty" },
  then,
  ...(other && { else: other }),
});
const n = (value: number): NeutralInstr => ({ op: "i32.const", value });
const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const CONSTANTS = seek(["i32.const"]);
const constantsIn = (body: NeutralInstr[]) => rowsOf(body, CONSTANTS).map((row) => codeRows().operand[row]);

describe("#9923 Wasm code as columns", () => {
  const validation = preparedValidationEnabled();
  beforeEach(forgetCode);
  afterEach(() => setPreparedValidation(validation));

  it("finds rows in the order of the code, at any depth", () => {
    const body = [n(1), branch([n(2), block([n(3)]), n(4)], [n(5)]), n(6), block([]), n(7)];
    expect(constantsIn(body)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("leads from a row to the instruction and its place", () => {
    const inner = [n(1), call(3)];
    const [row] = rowsOf([n(0), block(inner)], seek(["call"]));
    expect(siteAt(row!)).toEqual({ ops: inner, i: 1, op: call(3) });
    expect(siteAt(row!).ops).toBe(inner);
  });

  it("looks once at a list that several instructions share", () => {
    const [arm, single] = [[n(1)], [n(2)]];
    const body = [branch(arm, single), block(arm)];
    expect(constantsIn(body)).toEqual([1, 2]);
    expect(sharedIn(body)).toEqual(new Set([arm]));
  });

  it("holds the type and the field of a record access", () => {
    const [row] = rowsOf([{ op: "record.get", type: 7, field: 2 }], seek(["record.get"]));
    const { op, operand, detail } = codeRows();
    expect([op[row!], operand[row!], detail[row!]]).toEqual([opNumber("record.get"), 7, 2]);
  });

  it("sees nested code, tail calls and functions taken as values", () => {
    const body: NeutralInstr[] = [
      block([call(3), block([{ op: "return_call", funcIdx: 4 }])]),
      { op: "function.value", function: 5 },
    ];
    expect(valuesIn(body)).toEqual([5]);
    expect(holding("throw", "return_call")(body)).toBe(true);
    expect(holding("throw", "record.new")(body)).toBe(false);
    expect(mayContain(body, seek(["throw"]))).toBe(false);
  });

  it("finds a callee under its stable handle and under its index", () => {
    // The function with handle 0 stands at position 1.
    const mod = { imports: [], functions: [{}, {}], funcOrdinalToPosition: [1, 0] };
    const storage = mod as unknown as PhysicalModuleStorage<NeutralInstr>;
    const calls = callersOf(storage, new Set([1]));
    expect(calls([call(1)])).toBe(true);
    expect(calls([call(STABLE_FUNC_BASE)])).toBe(true);
    expect(calls([call(0), call(STABLE_FUNC_BASE + 1)])).toBe(false);
    expect(calls([{ op: "function.value", function: 1 }])).toBe(false);
    expect(holdersOf(storage, new Set([1]))([{ op: "function.value", function: STABLE_FUNC_BASE }])).toBe(true);
  });

  it("names the locals a list writes, those of nested lists included", () => {
    const inner: NeutralInstr[] = [n(0), { op: "local.tee", index: 2 }, { op: "local.set", index: 4 }];
    const body: NeutralInstr[] = [block(inner), n(0), { op: "local.set", index: 2 }, { op: "local.get", index: 9 }];
    expect([...localsWritten(body)].sort()).toEqual([2, 4]);
  });

  it("keeps every row when the columns move into larger room", () => {
    const lists = Array.from({ length: 6000 }, (_, i) => [n(i), block([n(i + 1)])]);
    for (const list of lists) contains(list, CONSTANTS);
    lists.forEach((list, i) => expect(constantsIn(list)).toEqual([i, i + 1]));
  });

  it("finds code that changed in place, with the checks on", () => {
    const body: NeutralInstr[] = [{ op: "nop" }];
    setPreparedValidation(false);
    expect(constantsIn(body)).toEqual([]);
    body.push({ op: "return" });
    setPreparedValidation(true);
    expect(() => constantsIn(body)).toThrow("changed in place");
  });

  it("takes no position from an initializer with an unknown key", () => {
    const [hashedString, initializer] = [7, 0];
    const literal = { type: { kind: "anyref" }, mutable: false, init: [{ op: "record.new", type: hashedString }] };
    const key = (index: number): NeutralInstr => ({ op: "global.get", index });
    const value: NeutralInstr = { op: "local.get", index: 0 };
    const positions = (...keys: NeutralInstr[]) => {
      const body = [value, ...keys, value, value, value, n(0), call(initializer)];
      const functions = [{ locals: [], body }];
      const mod = { imports: [], functions, funcOrdinalToPosition: [0], globals: [literal, literal, literal] };
      const layout = { initializers: [initializer], records: { fresh: initializer }, hashedString };
      const reads = compactReadPositions(
        mod as unknown as PhysicalModuleStorage<NeutralInstr>,
        layout as unknown as RecordLayout,
        [],
      );
      return [0, 1, 2].map((global) => reads.initialPosition(global));
    };
    expect(positions(key(0), key(1), key(2))).toEqual([0, 1, 2]);
    expect(positions(value, key(1), key(2))).toEqual([undefined, undefined, undefined]);
  });
});
