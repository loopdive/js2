// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9313: which conversions only make an index, and which variables get an i64 beside their f64. */
import { expect, it } from "vitest";
import { testedConversionsOf, indexVariablesOf } from "../src/ir/analysis/index-variables.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { asLabelId, irVal, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { definitionsIn } from "../src/ir/packed/definitions.js";
import { convertIndexes } from "../src/ir/passes/convert-indexes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("index-variables");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

const f64 = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, F64);
const i32 = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "i32", value }, I32);

/** The word of `key`, and whether it is an index below 9. */
function indexTest(b: IrFunctionBuilder, key: IrValueId) {
  const index = b.emitUnary("i32.trunc_sat_f64_s", key, I32);
  const isInt32 = b.emitBinary("f64.eq", b.emitUnary("f64.convert_i32_s", index, F64), key, I32);
  const isIndex = b.emitBinary("i32.and", isInt32, b.emitBinary("i32.lt_u", index, i32(b, 9), I32), I32);
  return { index, isInt32, isIndex };
}

type Build = (b: IrFunctionBuilder, key: IrValueId) => IrValueId;
function functionOf(build: Build): IrFunction {
  const b = new IrFunctionBuilder(ids.next("f"), [I32]);
  const key = b.addParam("key", F64);
  b.openBlock();
  b.terminate({ kind: "return", values: [build(b, key)] });
  return b.finish();
}

function found(fn: IrFunction) {
  const defs = definitionsIn(fn);
  const conversions = testedConversionsOf(fn, defs);
  const variables = indexVariablesOf(fn, defs, conversions);
  const count = conversions.filter((isIndex) => isIndex).length;
  const after = convertIndexes(fn);
  expect([...verifyIrFunction(fn), ...verifyIrFunction(after)]).toEqual([]);
  expect(after === fn).toBe(count === 0);
  return { conversions: count, variables };
}

it.each<[string, number, Build]>([
  [
    "takes a conversion that a select chooses where the test holds",
    1,
    (b, key) => {
      const { index, isIndex } = indexTest(b, key);
      return b.emitSelect(isIndex, index, i32(b, -1), I32);
    },
  ],
  [
    "leaves a conversion that a select chooses where the test fails",
    0,
    (b, key) => {
      const { index, isIndex } = indexTest(b, key);
      return b.emitSelect(isIndex, i32(b, -1), index, I32);
    },
  ],
  [
    "takes a conversion that is read where the test holds",
    1,
    (b, key) => {
      const { index, isIndex } = indexTest(b, key);
      return b.emitIfElseValue(
        isIndex,
        () => b.emitBinary("i32.add", index, i32(b, 1), I32),
        () => i32(b, 0),
        I32,
      );
    },
  ],
  [
    "keeps one that is read where the test fails",
    0,
    (b, key) => {
      const { index, isIndex } = indexTest(b, key);
      return b.emitIfElseValue(
        isIndex,
        () => i32(b, 0),
        () => b.emitBinary("i32.add", index, i32(b, 1), I32),
        I32,
      );
    },
  ],
  ["keeps one that the function returns", 0, (b, key) => indexTest(b, key).index],
  [
    "keeps one whose comparison counts without the test",
    0,
    (b, key) => {
      const { index, isInt32 } = indexTest(b, key);
      return b.emitBinary("i32.or", isInt32, b.emitBinary("i32.lt_u", index, i32(b, 9), I32), I32);
    },
  ],
  [
    "keeps one that a call takes, whose answer nothing asks for",
    0,
    (b, key) => {
      const { index, isIndex } = indexTest(b, key);
      b.emitCall(irUnitFuncRef(ids.next("callee")), [index], I32);
      return isIndex;
    },
  ],
  [
    "keeps one that a division takes, which can trap",
    0,
    (b, key) => {
      const { index, isInt32 } = indexTest(b, key);
      return b.emitBinary("i32.and", b.emitBinary("i32.div_s", i32(b, 9), index, I32), isInt32, I32);
    },
  ],
  [
    "takes one whose test nothing asks for",
    1,
    (b, key) => {
      indexTest(b, key);
      return i32(b, 0);
    },
  ],
  [
    "takes one that is tested for the same bits",
    1,
    (b, key) => {
      const index = b.emitUnary("i32.trunc_sat_f64_s", key, I32);
      const bitsOf = (number: IrValueId) => b.emitUnary("i64.reinterpret_f64", number, irVal({ kind: "i64" }));
      const isSame = b.emitBinary("i64.eq", bitsOf(b.emitUnary("f64.convert_i32_s", index, F64)), bitsOf(key), I32);
      return b.emitSelect(isSame, index, i32(b, -1), I32);
    },
  ],
  [
    "keeps one that is tested against another number",
    0,
    (b, key) => {
      const index = b.emitUnary("i32.trunc_sat_f64_s", b.emitBinary("f64.add", key, f64(b, 0.5), F64), I32);
      const isSame = b.emitBinary("f64.eq", b.emitUnary("f64.convert_i32_s", index, F64), key, I32);
      return b.emitIfElseValue(
        isSame,
        () => b.emitUnary("i32.eqz", index, I32),
        () => i32(b, 0),
        I32,
      );
    },
  ],
])("%s", (_name, conversions, build) => {
  expect(found(functionOf(build))).toEqual({ conversions, variables: [] });
});

/** `for (var i = key; test(i); i = next(i));` */
const loop =
  (next: (b: IrFunctionBuilder, i: IrValueId) => IrValueId): Build =>
  (b, key) => {
    const slot = b.declareSlot("i", { kind: "f64" });
    b.emitSlotWrite(slot, key);
    let condValue!: IrValueId;
    const cond = b.collectBodyInstrs(() => {
      condValue = indexTest(b, b.emitSlotRead(slot, F64)).isIndex;
    });
    const body = b.collectBodyInstrs(() => b.emitSlotWrite(slot, next(b, b.emitSlotRead(slot, F64))));
    b.emitWhileLoop({ cond, condValue, body, loopLabel: asLabelId(0) });
    return i32(b, 0);
  };

it.each<[string, number, (b: IrFunctionBuilder, i: IrValueId) => IrValueId]>([
  ["i + 1", 1, (b, i) => b.emitBinary("f64.add", i, f64(b, 1), F64)],
  ["2 + i", 1, (b, i) => b.emitBinary("f64.add", f64(b, 2), i, F64)],
  ["i - 1024", 1, (b, i) => b.emitBinary("f64.sub", i, f64(b, 1024), F64)],
  ["i + 1 - 3", 1, (b, i) => b.emitBinary("f64.sub", b.emitBinary("f64.add", i, f64(b, 1), F64), f64(b, 3), F64)],
  ["i + 1025", 0, (b, i) => b.emitBinary("f64.add", i, f64(b, 1025), F64)],
  ["i + 0.5", 0, (b, i) => b.emitBinary("f64.add", i, f64(b, 0.5), F64)],
  ["1 - i", 0, (b, i) => b.emitBinary("f64.sub", f64(b, 1), i, F64)],
  ["i * 2", 0, (b, i) => b.emitBinary("f64.mul", i, f64(b, 2), F64)],
])("a loop with i = %s has %i such variables", (_name, count, next) => {
  const { conversions, variables } = found(functionOf(loop(next)));
  expect([conversions, variables.length]).toEqual([1, count]);
});

it("makes the index in front of the loop, and not where the variable is written outside of it", () => {
  const fn = functionOf(loop((b, i) => b.emitBinary("f64.add", i, f64(b, 1), F64)));
  const { instrs } = convertIndexes(fn).blocks[0]!;
  const slots = instrs.flatMap((instr) =>
    instr.kind === "slot.write" ? [instr.slotIndex] : instr.kind === "while.loop" ? ["loop"] : [],
  );
  expect(slots).toEqual([0, 1, "loop"]);
});
