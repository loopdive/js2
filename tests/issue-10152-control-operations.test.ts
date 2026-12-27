// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10152) The rows of calls, operators, control flow and iteration, and what their readers make of them. */
import { expect, it } from "vitest";
import { verifyIrBackendLegality } from "../src/ir/analysis/backend-legality.js";
import { ownEffectsOf, stateSlotsOf } from "../src/ir/analysis/effects.js";
import { operandUses } from "../src/ir/analysis/operand-fates.js";
import type { IrInstrKind } from "../src/ir/core/instruction-fields.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import type { CONTROL_FLOW } from "../src/ir/core/operations/control-flow.js";
import type { ITERATOR_OPERATIONS, SUSPENSIONS } from "../src/ir/core/operations/iteration.js";
import type { VALUE_OPERATIONS } from "../src/ir/core/operations/values.js";
import { irVal, type IrType } from "../src/ir/core/types.js";
import { describeRows, OF_KIND, problems, sample } from "./helpers/operation-rows.js";

const { f64, i32, string, dynamic } = OF_KIND;
const RUNS = "reads any; writes any";
const EVERY = "linear,bytecode,porffor";
const arms = { then: [], else: [] };
const loop = { cond: [], body: [], params: [] };
const oneCase = { tests: [1], bodies: [[]] };
const abs = { id: "math.abs", version: 1, result: 9, resultType: f64 };

describeRows<keyof (typeof VALUE_OPERATIONS & typeof CONTROL_FLOW & typeof ITERATOR_OPERATIONS & typeof SUSPENSIONS)>(
  "#10152",
  {
    const: [EVERY, "-", { value: { kind: "i32", value: 1 } }],
    call: [`opaque; ${RUNS}; ${EVERY}`, "-,-"],
    intrinsic: ["read; linear", "-,-", abs],
    binary: [EVERY, "-,-,-", { op: "f64.add" }],
    unary: [`read; ${EVERY}`, "-,-", { op: "f64.neg" }],
    select: [`read,carried,carried; ${EVERY}`, "i32,-,-,-"],
    "raw.wasm": [`${RUNS}; any slot`, "none", { ops: [], stackDelta: 0 }],
    if: [`read,carried,carried; ${EVERY}`, "i32,-,-,-", arms],
    "if.stmt": ["read; linear,porffor", "i32,none", arms],
    "labeled.block": ["linear", "none"],
    switch: ["read; slots 1; linear", "-,none", oneCase],
    "loop.param": ["control; linear,porffor", "-"],
    "while.loop": ["read,read,read; linear,porffor", "-,i32,-,none", loop],
    "for.loop": ["read,read,read; linear,porffor", "-,i32,-,none", { ...loop, update: [] }],
    "br.label": ["control; linear,porffor", "none"],
    "early.return": ["returned; control; linear,porffor", "-,none"],
    throw: ["opaque; control; bytecode", "-,none"],
    try: ["", "none"],
    "iter.new": [`opaque; ${RUNS}`, "-,-"],
    "iter.next": [`opaque; ${RUNS}`, "-,-"],
    "iter.done": ["opaque; reads any", "-,i32"],
    "iter.value": ["opaque; reads any", "-,-"],
    "iter.return": [`opaque; ${RUNS}`, "-,none"],
    "forof.iter": [`opaque; ${RUNS}; slots 3`, "-,none"],
    await: [`opaque; ${RUNS}; control`, "-,-"],
    "async.return": [`returned; ${RUNS}; control`, "-,-"],
    "async.throw": [`opaque; ${RUNS}; control`, "-,-"],
    "gen.start": [`opaque; ${RUNS}; control`, "-,-"],
    "gen.yield": [`opaque; ${RUNS}; control`, "-,-"],
    "gen.push": [`opaque; ${RUNS}; any slot`, "-,none"],
    "gen.epilogue": [`${RUNS}; any slot`, "-"],
    "gen.yieldStar": [`opaque; ${RUNS}; any slot`, "-,none"],
    "gen.setReturn": [`opaque; ${RUNS}; any slot`, "-,none"],
  },
);

const changed = (kind: IrInstrKind, fields: object, resultType: IrType | null = null) =>
  sample(kind, resultType, fields);

it("#10152 a call does what is known about its callee", () => {
  const effects = { reads: ["cell"], writes: [], throws: true, creates: false };
  expect(ownEffectsOf(changed("call", { effects }))).toMatchObject({ writes: new Set(), throws: true, creates: false });
  expect([...ownEffectsOf(changed("call", { effects })).reads]).toEqual(["cell"]);
  expect(ownEffectsOf(changed("call", { effects: { ...effects, throws: false, creates: true } }))).toMatchObject({
    throws: false,
    creates: true,
  });
});

it("#10152 what an operator or an intrinsic compares or makes its result of", () => {
  const fates = (kind: IrInstrKind, fields: object, type = i32) =>
    operandUses(changed(kind, fields, type)).map(({ fate }) => fate);
  expect(fates("binary", { op: "i32.eq" })).toEqual(["identity", "identity"]);
  expect(fates("binary", { op: "i32.ne" })).toEqual(["identity", "identity"]);
  expect(fates("binary", { op: "i32.add" })).toEqual([]);
  expect(fates("unary", { op: "ref.is_null" })).toEqual(["read"]);
  expect(fates("intrinsic", { id: "js.value.strict_eq", args: [0, 1] })).toEqual(["identity", "identity"]);
  expect(fates("intrinsic", { id: "js.value.add", args: [0, 1] }, dynamic)).toEqual(["carried", "carried"]);
});

it("#10152 some state is in slots that another field than the row's holds", () => {
  expect(stateSlotsOf(changed("try", { catchClause: { payloadSlot: 3, body: [] } }))).toEqual([3]);
  expect(stateSlotsOf(changed("try", { catchClause: { payloadSlot: -1, body: [] } }))).toEqual([]);
  expect(stateSlotsOf(changed("gen.yield", { delegation: { receivedSlot: 2, modeSlot: 4 } }))).toEqual([2, 4]);
});

it.each<[IrInstrKind, object, string, string, string]>([
  ["const", { value: { kind: "i64", value: 1n } }, "", "const 'i64'", ""],
  ["const", { value: { kind: "f32", value: 1 } }, "", "", "const 'f32'"],
  ["const", { value: { kind: "undefined" } }, "const 'undefined'", "const 'undefined'", "const 'undefined'"],
  ["binary", { op: "i32.add" }, "", "binary op 'i32.add'", ""],
  [
    "intrinsic",
    { ...abs, id: "math.pow", resultType: null },
    "semantic intrinsic 'math.pow' without a native backend operation",
    "semantic intrinsic 'math.pow'",
    "semantic intrinsic 'math.pow'",
  ],
  [
    "try",
    {},
    "IR instruction 'try' at the function-lowering boundary",
    "IR instruction 'try'",
    "IR instruction 'try' before typed Porffor lowering",
  ],
])("#10152 backends lack %s, case %#", (kind, fields, ...lacks) => {
  const block = {
    id: 0,
    blockArgs: [],
    blockArgTypes: [],
    instrs: [changed(kind, fields)],
    terminator: { kind: "return", values: [] },
  };
  const func = { name: "f", params: [], resultTypes: [], blocks: [block], valueCount: 10 } as unknown as IrFunction;
  for (const [place, backend] of (["linear", "bytecode", "porffor"] as const).entries())
    expect(verifyIrBackendLegality(func, backend).map(({ message }) => message)).toEqual(
      lacks[place] ? [`block 0 instr ${kind}: ${backend} backend does not support ${lacks[place]}`] : [],
    );
});

const nullable: IrType = { kind: "vec", elementType: f64! };
const support = (nullability: boolean) =>
  ({
    kind: "support-ref",
    ref: { kind: "type", name: "s", binding: { kind: "support", bindingId: "ir-binding:v1:type:a" } },
    nullable: nullability,
  }) as unknown as IrType;

it.each<[IrInstrKind, object, IrType | null, (IrType | undefined)[], string[]]>([
  ["const", { value: { kind: "bool", value: true } }, f64!, [], ["const bool resultType must be i32, got f64"]],
  ["const", { value: { kind: "f64", value: 1 } }, i32!, [], ["const f64 resultType must be f64, got i32"]],
  ["const", { value: { kind: "null", ty: nullable } }, nullable, [], []],
  ["binary", { op: "f64.add" }, f64!, [i32, f64], ["f64.add lhs must be f64, got i32 (value 0)"]],
  [
    "binary",
    { op: "f64.lt" },
    f64!,
    [f64, dynamic],
    [
      "f64.lt rhs is dynamic — scalar ops require an explicit unbox (#2949) (value 1)",
      "f64.lt resultType must be i32, got f64",
    ],
  ],
  ["unary", { op: "f64.neg" }, f64!, [i32], ["f64.neg operand must be f64, got i32 (value 0)"]],
  ["select", {}, f64!, [i32, f64, i32], ["select whenFalse must be f64 (the resultType), got i32 (value 2)"]],
  ["if", arms, i32!, [i32, f64, i32], ["if thenValue must be i32 (the resultType), got f64 (value 1)"]],
  ["if", arms, string!, [i32, string, dynamic], []],
  [
    "select",
    {},
    support(true),
    [i32, support(true), support(false)],
    ["select whenFalse support-ref identity/nullability mismatch"],
  ],
  ["switch", oneCase, null, [string], ["switch disc must be i32/f64, got string"]],
  ["switch", oneCase, null, [f64], []],
  ["switch", { ...oneCase, discSlot: 1 }, null, [], ["switch discSlot 1 out of bounds (function has 1 slots)"]],
  ["switch", { tests: [1], bodies: [] }, null, [], ["switch tests (1) and bodies (0) must be parallel"]],
  ["switch", { tests: [null, null], bodies: [[], []] }, null, [], ["switch has more than one default clause"]],
  [
    "forof.iter",
    { resultSlot: 1, elementSlot: 2 },
    null,
    [],
    [
      "forof.iter resultSlot 1 out of bounds (function has 1 slots)",
      "forof.iter elementSlot 2 out of bounds (function has 1 slots)",
    ],
  ],
  [
    "intrinsic",
    { ...abs, args: [0] },
    f64!,
    [irVal({ kind: "i64" })],
    ["math.abs argument 0 does not match its v1 signature"],
  ],
])("#10152 %s with %j and result %j refuses", (kind, fields, resultType, operands, expected) => {
  expect(problems(changed(kind, fields, resultType), operands)).toEqual(expected);
});
