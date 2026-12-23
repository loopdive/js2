// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  DATE_COMPONENT_GETTERS,
  DATE_COMPONENTS,
  DATE_LEGACY_YEAR_BASE,
  DATE_SET_YEAR,
  type DateComponent,
  type DateComponentGetter,
  type DateFieldMethod,
} from "../../shared/contracts/date-components.js";
import { DATE_UTC_DEFAULTS } from "../../shared/contracts/date-utc.js";
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BUILTIN_RUNG_NAMES, REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { branded, receiverKinds, requireBrand } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, closureCall, realmCall, type RealmConstruction } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders, PrimitiveHints } from "./dynamic-value-chains.js";
import { IS_OBJECT, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, F64, booleanOf, numberConst } from "./dynamic-value-types.js";

/**
 * (#8154) A native program holds no clock capability (#8062): its current time is frozen at the epoch, as the
 * standalone async clock's (`async.native.clock-zero`). `new Date()` and `Date.now()` read it. Standalone-only policy
 * until #8062: this legalization runs only on the native dynamic lane (`nativeDynamicLane`: wasmgc standalone), so a
 * WASI program, whose legacy Date reads `clock_time_get`, never gets the frozen time.
 */
const FROZEN_CLOCK_TIME = 0;

/** Arguments have already been evaluated. Coerce only the supplied calendar parts, in order. */
function dateCalendarTime(
  b: ObjectStaticBuilders,
  { instr, args, argumentVector }: Pick<BuiltinCall, "args" | "argumentVector"> & { instr: IrInstr },
  result: IrValueId,
): IrInstr[] {
  const body: IrInstr[] = [];
  const count = b.fresh();
  if (argumentVector !== undefined) body.push(argumentCount(argumentVector, count));
  const parts = DATE_UTC_DEFAULTS.map((absent, index) => {
    const part = b.fresh();
    if (argumentVector === undefined) {
      const value = args[index];
      body.push(...(value === undefined ? [numberConst(absent, part)] : b.toNumber(instr, value, part)));
      return part;
    }
    const [position, present, value] = [b.fresh(), b.fresh(), b.fresh()];
    body.push(
      numberConst(index, position),
      { kind: "binary", op: "f64.lt", lhs: position, rhs: count, result: present, resultType: BOOLEAN },
      b.branch(
        present,
        (r) => [closureCall(IR_CLOSURE_ARGUMENT, [argumentVector, position], value), ...b.toNumber(instr, value, r)],
        (r) => [numberConst(absent, r)],
        part,
        F64,
      ),
    );
    return part;
  });
  return [...body, realmCall("js.object.date-utc", parts, result)];
}

/** (#7909) A call of the realm's `Date.now`: the current time. */
export function dateNow(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const time = b.fresh();
  return [numberConst(FROZEN_CLOCK_TIME, time), b.intrinsic(call.instr, "js.number.box", [time], result)];
}

export function dateUTC(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const time = b.fresh();
  return [...dateCalendarTime(b, call, time), b.intrinsic(call.instr, "js.number.box", [time], result)];
}

/** (#8441) A new Date of the calendar parts in the arguments of `call`, at least two, into `result`. */
export function dateOfArguments(
  b: ObjectStaticBuilders,
  call: Parameters<typeof dateCalendarTime>[1],
  result: IrValueId,
): IrInstr[] {
  const time = b.fresh();
  return [...dateCalendarTime(b, call, time), realmCall("js.object.create-date", [time], result)];
}

/**
 * Construct a Date from evaluated arguments; (§21.4.2.1 step 3) `Date()` called as a function answers the current
 * time's ToDateString and ignores its arguments.
 */
export function dynamicDateConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const input = args[0];
  const time = b.fresh();
  if (instr.kind !== "dyn.construct")
    return [numberConst(FROZEN_CLOCK_TIME, time), realmCall("js.object.date-to-string", [time], result)];
  const create = realmCall("js.object.create-date", [time], result);
  if (input === undefined) return [numberConst(FROZEN_CLOCK_TIME, time), create];
  if (args.length > 1) return dateOfArguments(b, { instr, args }, result);
  return [...valueTime(b, instr, input, time), create];
}

/**
 * (§21.4.2.1 step 4.b) The time value of `new Date(value)`'s one argument, into the f64 `result`: a Date's own (its
 * private slot), else that of its ToPrimitive (hint default): a String's parse, any other primitive's ToNumber. A
 * function's source text never parses, so without `@@toPrimitive` (no Symbol) a function takes the variant that reads
 * the text as NaN (`PrimitiveHints`).
 */
function valueTime(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const hints: PrimitiveHints = {
    object: "default",
    function: b.admitted.includes("symbol") ? "default" : "number",
  };
  return b.kindChain(
    instr,
    value,
    result,
    (kind, r) => {
      if (kind === "string") return [realmCall("js.object.date-parse", [value], r)];
      if (!IS_OBJECT[kind]) return b.toNumber(instr, value, r, [kind]);
      const converted: Arm = (s) => {
        const primitive = b.primitiveOf(instr, value, hints, [kind]);
        return [...primitive.instrs, ...valueTime(b, instr, primitive.value, s)];
      };
      if (!isOrdinaryObject(kind)) return converted(r);
      const copied: Arm = (s) => [realmCall("js.object.date-time", [value], s)];
      return branded(b, value, REALM_BRAND.date, copied, converted, F64)(r);
    },
    b.kinds.kindsOf(value),
    F64,
  );
}

/**
 * ThisTimeValue (§21.4.4): `access` of a Date `receiver` of `kinds`, else the TypeError, before any argument is
 * coerced.
 */
const thisTimeValue = (
  b: ChainBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
  access: Arm,
  result: IrValueId,
): IrInstr[] => requireBrand(b, instr, receiver, kinds, REALM_BRAND.date, "this is not a Date object", access, result);

/** ThisTimeValue of a built-in call's receiver (`thisTimeValue`). */
const thisTimeValueOfCall = (
  b: ChainBuilders,
  { instr, receiver, detached }: BuiltinCall,
  access: Arm,
  result: IrValueId,
): IrInstr[] => thisTimeValue(b, instr, receiver, receiverKinds(b, receiver, detached), access, result);

/** The time value of the Date `receiver`, boxed: `getTime`'s and `valueOf`'s answer. */
const timeValue =
  (b: ChainBuilders, instr: IrInstr, receiver: IrValueId): Arm =>
  (r) => {
    const time = b.fresh();
    return [realmCall("js.object.date-time", [receiver], time), b.intrinsic(instr, "js.number.box", [time], r)];
  };

/** The time value's own methods: read the slot, or (`setTime`) coerce the argument and store it. */
export function dateTimeMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: (typeof BUILTIN_RUNG_NAMES.dateTime)[number],
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const setTime: Arm = (r) => {
    const [coerce, number] = coercedArgument(b, instr, args[0]);
    const time = b.fresh();
    return [
      ...coerce,
      realmCall("js.object.set-date-time", [receiver, number], time),
      b.intrinsic(instr, "js.number.box", [time], r),
    ];
  };
  return thisTimeValueOfCall(b, call, name === "getTime" ? timeValue(b, instr, receiver) : setTime, result);
}

/**
 * (#8297) Date.prototype's conversion methods of a `receiver` of `kinds` (`conversionMethods`, which ToPrimitive of a
 * Date calls): `valueOf`'s time value (§21.4.4.44) and `toString`'s ToDateString (§21.4.4.41).
 */
export function dateMethodAnswer(
  b: ChainBuilders,
  instr: IrInstr,
  name: "toString" | "valueOf",
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
): Arm {
  const text: Arm = (r) => {
    const time = b.fresh();
    return [realmCall("js.object.date-time", [receiver], time), realmCall("js.object.date-to-string", [time], r)];
  };
  return (r) => thisTimeValue(b, instr, receiver, kinds, name === "valueOf" ? timeValue(b, instr, receiver) : text, r);
}

/** ToNumber of the argument `value`, `undefined` where the call passed none: the steps and the Number. */
function coercedArgument(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
): [steps: IrInstr[], number: IrValueId] {
  const argument = value ?? b.fresh();
  const number = b.fresh();
  return [
    [
      ...(value === undefined ? [b.intrinsic(instr, "js.value.undefined", [], argument)] : []),
      ...b.toNumber(instr, argument, number),
    ],
    number,
  ];
}

/** The time value's field `name` (`js.object.date-component`), NaN for an invalid time, into `result`. */
const component = (b: ObjectStaticBuilders, time: IrValueId, name: DateComponent, result: IrValueId): IrInstr[] =>
  b.selectorCall("js.object.date-component", [time], DATE_COMPONENTS.indexOf(name), result);

/** A getter's Number of the time value: its component, or (§B.2.3.1) `getYear`'s year less 1900. */
function getterValue(
  b: ObjectStaticBuilders,
  time: IrValueId,
  name: DateComponentGetter,
  result: IrValueId,
): IrInstr[] {
  if (name !== "getYear") return component(b, time, DATE_COMPONENT_GETTERS[name], result);
  const [year, base] = [b.fresh(), b.fresh()];
  return [
    ...component(b, time, "year", year),
    numberConst(DATE_LEGACY_YEAR_BASE, base),
    { kind: "binary", op: "f64.sub", lhs: year, rhs: base, result, resultType: F64 },
  ];
}

/**
 * Annex B's `setYear` (§B.2.3.2) of the time value `time`, read before the year is coerced: MakeDate of the year (whose
 * 0-99 mapping is `js.object.date-utc`'s own MakeFullYear) and the time's other fields, or, for an invalid time, which
 * counts as +0, `Date.UTC`'s defaults. The stored, clipped time into `result`.
 */
function setYear(
  b: ObjectStaticBuilders,
  { instr, receiver, args }: BuiltinCall,
  time: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [coerce, year] = coercedArgument(b, instr, args[0]);
  const [valid, updated] = [b.fresh(), b.fresh()];
  const fieldsOf = (parts: (part: IrValueId, index: number) => IrInstr[]) => (r: IrValueId) => {
    const values = DATE_UTC_DEFAULTS.slice(1).map(() => b.fresh());
    return [...values.flatMap(parts), realmCall("js.object.date-utc", [year, ...values], r)];
  };
  return [
    ...coerce,
    booleanOf("f64.eq", time, time, valid),
    b.branch(
      valid,
      fieldsOf((part, index) => component(b, time, DATE_COMPONENTS[index + 1]!, part)),
      fieldsOf((part, index) => [numberConst(DATE_UTC_DEFAULTS[index + 1]!, part)]),
      updated,
      F64,
    ),
    realmCall("js.object.set-date-time", [receiver, updated], result),
  ];
}

/** (#8154) A component getter (§21.4.4; local time is UTC) or Annex B's `setYear`. */
export function dateFieldMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: DateFieldMethod,
  result: IrValueId,
): IrInstr[] {
  return thisTimeValueOfCall(
    b,
    call,
    (r) => {
      const [time, value] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.date-time", [call.receiver], time),
        ...(name === DATE_SET_YEAR ? setYear(b, call, time, value) : getterValue(b, time, name, value)),
        b.intrinsic(call.instr, "js.number.box", [value], r),
      ];
    },
    result,
  );
}
