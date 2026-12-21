// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8328) String's statics the realm's built-in caller answers by identity (`dynamic-builtin-call.ts`), each over its
 * whole argument vector: §22.1.2.1 fromCharCode and §22.1.2.2 fromCodePoint. Both convert the arguments left to right
 * into one flat UTF-16 buffer ({@link fromCodes}); they differ in the code units one argument writes
 * ({@link CODE_UNITS}).
 */
import { NATIVE_STRING_STATICS } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { stringStaticId, type NativeStringStatic } from "./builtin-prototype-keys.js";
import { identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import type { FunctionMethodBuilders } from "./dynamic-function-methods.js";
import { INDEX, forEachArgument, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { argumentCount, rangeErrorAnswer, realmCall } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { F64, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/** The statics a value of `program` may be: those its source names, where it reads the String constructor. */
export const heldStringStatics = (program: LegalizationProgram): readonly NativeStringStatic[] =>
  program.objects.realmFamilies.has("wrapper")
    ? NATIVE_STRING_STATICS.filter((name) => program.objects.methodValues.has(name))
    : [];

/** The catalog ids of {@link heldStringStatics}. */
export const heldStringStaticIds = (program: LegalizationProgram): readonly string[] =>
  heldStringStatics(program).map(stringStaticId);

/** How one static fills `buffer`, which holds {@link Units.perArgument} code units for each argument. */
interface Units {
  readonly perArgument: number;
  /** Before the first argument. */
  readonly start: IrInstr[];
  /** The code units of `numeric`, the ToNumber of the argument at `index`. */
  readonly store: (numeric: IrValueId, index: IrValueId) => IrInstr[];
  /** The string of the code units stored, into `result`. */
  readonly finish: (result: IrValueId) => IrInstr[];
}

const put = (buffer: IrValueId, at: IrValueId, unit: IrValueId): IrInstr =>
  realmCall("js.object.string-buffer-put", [buffer, at, unit]);

/** ToUint16 of each argument (the buffer's put takes it) at the argument's own index. */
function charCodeUnits(buffer: IrValueId): Units {
  return {
    perArgument: 1,
    start: [],
    store: (numeric, index) => [put(buffer, index, numeric)],
    finish: (result) => [carried(buffer, result)],
  };
}

const LAST_CODE_POINT = 0x10ffff;
const FIRST_SUPPLEMENTARY = 0x10000;
const SURROGATE_SPAN = 0x400;
const [LEAD_BASE, TRAIL_BASE] = [0xd800, 0xdc00];

/**
 * §22.1.2.2 steps 2.b-d: a RangeError unless the Number is an integral code point, else UTF16EncodeCodePoint of it
 * (§11.1.1) at the write position, which a slot carries across arguments since an argument writes one unit or two.
 */
function codePointUnits(b: FunctionMethodBuilders, instr: Call, buffer: IrValueId): Units {
  const position = b.slot("fromCodePoint position", INDEX);
  const number = (value: number): [IrInstr, IrValueId] => {
    const result = b.fresh();
    return [numberConst(value, result), result];
  };
  const [[zeroConst, zero], [oneConst, one], [lastConst, last]] = [number(0), number(1), number(LAST_CODE_POINT)];
  const [[firstConst, first], [spanConst, span]] = [number(FIRST_SUPPLEMENTARY), number(SURROGATE_SPAN)];
  const [[leadConst, leadBase], [trailConst, trailBase]] = [number(LEAD_BASE), number(TRAIL_BASE)];
  const arithmetic = (op: IrBinop, lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr => ({
    kind: "binary",
    op,
    lhs,
    rhs,
    result,
    resultType: F64,
  });
  /** `units` from `at` on, then the position after them. */
  const append = (at: IrValueId, units: readonly IrValueId[]): IrInstr[] => {
    let cursor = at;
    const stored = units.flatMap((unit) => {
      const [here, next] = [cursor, b.fresh()];
      cursor = next;
      return [put(buffer, here, unit), arithmetic("f64.add", here, one, next)];
    });
    return [...stored, writeSlot(position, cursor)];
  };
  const surrogates = (numeric: IrValueId, at: IrValueId): IrInstr[] => {
    const [offset, quotient, high, lead, low, rest, trail] = Array.from({ length: 7 }, b.fresh);
    return [
      arithmetic("f64.sub", numeric, first, offset),
      arithmetic("f64.div", offset, span, quotient),
      { kind: "unary", op: "f64.floor", rand: quotient, result: high, resultType: F64 },
      arithmetic("f64.add", high, leadBase, lead),
      arithmetic("f64.mul", high, span, low),
      arithmetic("f64.sub", offset, low, rest),
      arithmetic("f64.add", rest, trailBase, trail),
      ...append(at, [lead, trail]),
    ];
  };
  return {
    perArgument: 2,
    start: [zeroConst, oneConst, lastConst, firstConst, spanConst, leadConst, trailConst, writeSlot(position, zero)],
    store: (numeric) => {
      const [whole, integral, nonNegative, inRange, bounded, valid, basic, at] = Array.from({ length: 8 }, b.fresh);
      return [
        { kind: "unary", op: "f64.trunc", rand: numeric, result: whole, resultType: F64 },
        // NaN equals nothing, so it is not integral; an infinity is, and fails the range.
        booleanOf("f64.eq", whole, numeric, integral),
        booleanOf("f64.le", zero, numeric, nonNegative),
        booleanOf("f64.le", numeric, last, inRange),
        booleanOf("i32.and", nonNegative, inRange, bounded),
        booleanOf("i32.and", integral, bounded, valid),
        booleanOf("f64.lt", numeric, first, basic),
        readSlot(position, at),
        statementIf(
          valid,
          [statementIf(basic, append(at, [numeric]), surrogates(numeric, at))],
          rangeErrorAnswer(b, instr, "Invalid code point", b.fresh()),
        ),
      ];
    },
    finish: (result) => {
      const [length, start, end] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        readSlot(position, length),
        { kind: "const", value: { kind: "i32", value: 0 }, result: start, resultType: I32 },
        { kind: "unary", op: "i32.trunc_sat_f64_s", rand: length, result: end, resultType: I32 },
        realmCall("js.object.string-substring", [buffer, start, end], result),
      ];
    },
  };
}

const CODE_UNITS: Readonly<
  Record<NativeStringStatic, (b: FunctionMethodBuilders, instr: Call, buffer: IrValueId) => Units>
> = {
  fromCharCode: (_b, _instr, buffer) => charCodeUnits(buffer),
  fromCodePoint: codePointUnits,
};

/** `String.<name>` of the argument `vector` into `result`: each argument's ToNumber in order, its units stored. */
function fromCodes(
  b: FunctionMethodBuilders,
  instr: Call,
  name: NativeStringStatic,
  vector: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [count, perArgument, capacity, buffer, zero] = Array.from({ length: 5 }, b.fresh);
  const units = CODE_UNITS[name](b, instr, buffer);
  return [
    argumentCount(vector, count),
    numberConst(units.perArgument, perArgument),
    { kind: "binary", op: "f64.mul", lhs: count, rhs: perArgument, result: capacity, resultType: F64 },
    realmCall("js.object.string-buffer", [capacity], buffer),
    ...units.start,
    numberConst(0, zero),
    ...forEachArgument(b, `${name} index`, vector, zero, count, (argument, index) => {
      const numeric = b.fresh();
      return [...b.toNumber(instr, argument, numeric), ...units.store(numeric, index)];
    }),
    ...units.finish(result),
  ];
}

/** The caller's rungs: `callee` is a held static, answered by {@link fromCodes} of the call's `vector`. */
export const stringStaticTests = (
  b: FunctionMethodBuilders,
  instr: Call,
  callee: IrValueId,
  vector: IrValueId,
): (() => BuiltinMethodTest)[] =>
  heldStringStatics(b.program).map(
    (name) => () => identityTest(b, instr, stringStaticId(name), callee, (r) => fromCodes(b, instr, name, vector, r)),
  );
