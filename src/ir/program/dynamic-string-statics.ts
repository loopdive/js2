// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8328) String's statics the realm's built-in caller answers by identity (`dynamic-builtin-call.ts`), each over its
 * whole argument vector ({@link STATIC_ANSWERS}): §22.1.2.1 fromCharCode, §22.1.2.2 fromCodePoint and (#8215) §22.1.2.4
 * raw (`dynamic-string-raw.ts`). The first two convert the arguments left to right into one flat UTF-16 buffer
 * ({@link fromCodes}); they differ in the code units one argument writes. (#7682) A site that names fromCharCode with
 * few arguments or known numbers answers it over them, without a vector ({@link charCodeSiteTests}).
 */
import { NATIVE_STRING_STATICS } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall, Call } from "./builtin-method-algorithms.js";
import { stringStaticId, type NativeStringStatic } from "./builtin-prototype-keys.js";
import { identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import type { CallerCall, FunctionMethodBuilders } from "./dynamic-function-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { stringRaw } from "./dynamic-string-raw.js";
import { INDEX, callArguments, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { rangeErrorAnswer, realmCall } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { F64, booleanOf, carried, numberConst, numberOf, statementIf } from "./dynamic-value-types.js";
import { LEADING_SURROGATE, SUPPLEMENTARY, SURROGATE_COUNT, TRAILING_SURROGATE } from "./string-operands.js";

/** The statics a value of `program` may be: those its source names, where it reads the String constructor. */
const heldStringStatics = (program: LegalizationProgram): readonly NativeStringStatic[] =>
  program.objects.realmFamilies.has("wrapper")
    ? NATIVE_STRING_STATICS.filter((name) => program.objects.methodValues.has(name))
    : [];

/** The catalog ids of {@link heldStringStatics}. */
export const heldStringStaticIds = (program: LegalizationProgram): readonly string[] =>
  heldStringStatics(program).map(stringStaticId);

/** How one static fills its buffer. */
interface Units {
  /** The code units the buffer holds for `count` arguments: `instrs` define `value`. */
  readonly capacity: { readonly instrs: IrInstr[]; readonly value: IrValueId };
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
function charCodeUnits(count: IrValueId, buffer: IrValueId): Units {
  return {
    capacity: { instrs: [], value: count },
    start: [],
    store: (numeric, index) => [put(buffer, index, numeric)],
    finish: (result) => [carried(buffer, result)],
  };
}

const LAST_CODE_POINT = 0x10ffff;

/**
 * §22.1.2.2 steps 2.b-d: a RangeError unless the Number is an integral code point, else UTF16EncodeCodePoint of it
 * (§11.1.1) at the write position, which a slot carries across arguments since an argument writes one unit or two.
 */
function codePointUnits(b: ObjectStaticBuilders, instr: Call, count: IrValueId, buffer: IrValueId): Units {
  const position = b.slot("fromCodePoint position", INDEX);
  const [capacity, zero, one, last, first, span, leadBase, trailBase] = Array.from({ length: 8 }, b.fresh);
  /** `units` from `at` on, then the position after them. */
  const append = (at: IrValueId, units: readonly IrValueId[]): IrInstr[] => {
    let cursor = at;
    const stored = units.flatMap((unit) => {
      const [here, next] = [cursor, b.fresh()];
      cursor = next;
      return [put(buffer, here, unit), numberOf("f64.add", here, one, next)];
    });
    return [...stored, writeSlot(position, cursor)];
  };
  const surrogates = (numeric: IrValueId, at: IrValueId): IrInstr[] => {
    const [offset, quotient, high, lead, low, rest, trail] = Array.from({ length: 7 }, b.fresh);
    return [
      numberOf("f64.sub", numeric, first, offset),
      numberOf("f64.div", offset, span, quotient),
      { kind: "unary", op: "f64.floor", rand: quotient, result: high, resultType: F64 },
      numberOf("f64.add", high, leadBase, lead),
      numberOf("f64.mul", high, span, low),
      numberOf("f64.sub", offset, low, rest),
      numberOf("f64.add", rest, trailBase, trail),
      ...append(at, [lead, trail]),
    ];
  };
  return {
    capacity: { instrs: [numberOf("f64.add", count, count, capacity)], value: capacity },
    start: [
      numberConst(0, zero),
      numberConst(1, one),
      numberConst(LAST_CODE_POINT, last),
      numberConst(SUPPLEMENTARY, first),
      numberConst(SURROGATE_COUNT, span),
      numberConst(LEADING_SURROGATE, leadBase),
      numberConst(TRAILING_SURROGATE, trailBase),
      writeSlot(position, zero),
    ],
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

/** A static whose string is `unitsOf` each argument: the ToNumber of every argument in order, its units stored. */
const fromCodes =
  (
    name: NativeStringStatic,
    unitsOf: (b: ObjectStaticBuilders, instr: Call, count: IrValueId, buffer: IrValueId) => Units,
  ) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr } = call;
    const [count, buffer] = [b.fresh(), b.fresh()];
    const input = callArguments(b, `${name} index`, call, count);
    const units = unitsOf(b, instr, count, buffer);
    return [
      input.count,
      ...units.capacity.instrs,
      realmCall("js.object.string-buffer", [units.capacity.value], buffer),
      ...units.start,
      ...input.each((argument, index) => {
        const numeric = b.fresh();
        return [...b.toNumber(instr, argument, numeric), ...units.store(numeric, index)];
      }),
      ...units.finish(result),
    ];
  };
const fromCharCode = fromCodes("fromCharCode", (_b, _instr, count, buffer) => charCodeUnits(count, buffer));

type StaticAnswer = (b: FunctionMethodBuilders, call: CallerCall, result: IrValueId) => IrInstr[];

/** What each static answers for the call's argument vector. */
const STATIC_ANSWERS: Readonly<Record<NativeStringStatic, StaticAnswer>> = {
  fromCharCode,
  fromCodePoint: fromCodes("fromCodePoint", codePointUnits),
  raw: (b, { instr, argumentVector }, result) => stringRaw(b, instr, argumentVector, result),
};

/** The caller's rungs: the callee is a held static, answered by its {@link STATIC_ANSWERS} of the call's vector. */
export const stringStaticTests = (b: FunctionMethodBuilders, call: CallerCall): (() => BuiltinMethodTest)[] =>
  heldStringStatics(b.program).map(
    (name) => () =>
      identityTest(b, call.instr, stringStaticId(name), call.callee, (r) => STATIC_ANSWERS[name](b, call, r)),
  );

/** Bound the generated stores. Only a short list can afford general ToNumber
 * branches. Known Numbers use the same conversion and keep the original f64. */
function scalarCodes(b: ObjectStaticBuilders, { args }: BuiltinCall): boolean {
  return (
    args.length <= 2 ||
    (args.length <= 64 &&
      args.every((value) => {
        const kinds = b.kinds.kindsOf(value);
        return kinds.length === 1 && kinds[0] === "number";
      }))
  );
}

/** (#7682) The rung of a site that calls the member `name` of its receiver, where that may be String.fromCharCode. */
export const charCodeSiteTests = (
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: string | undefined,
): (() => BuiltinMethodTest)[] =>
  name === "fromCharCode" && scalarCodes(b, call) && heldStringStatics(b.program).includes(name)
    ? [() => identityTest(b, call.instr, stringStaticId(name), call.callee, (result) => fromCharCode(b, call, result))]
    : [];
