// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  DATE_COMPONENT_GETTERS,
  DATE_COMPONENTS,
  DATE_LEGACY_YEAR_BASE,
  DATE_SET_YEAR,
  DATE_TO_ISO_STRING,
  type DateComponent,
  type DateComponentGetter,
  type DateFieldMethod,
} from "../../shared/contracts/date-components.js";
import { DATE_UTC_DEFAULTS } from "../../shared/contracts/date-utc.js";
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BUILTIN_RUNG_NAMES, REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds, requireBrand } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  argumentCount,
  closureCall,
  rangeErrorAnswer,
  realmCall,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { isOrdinaryObject } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanOf, numberConst } from "./dynamic-value-types.js";

/**
 * (#8154) A native program holds no clock capability (#8062): its current time is frozen at the epoch, as the
 * standalone async clock's (`async.native.clock-zero`). `new Date()` and `Date.now()` read it. Standalone-only policy
 * until #8062: this legalization runs only on the native dynamic lane (`nativeDynamicLane`: wasmgc standalone), so a
 * WASI program, whose legacy Date reads `clock_time_get`, never gets the frozen time.
 */
const FROZEN_CLOCK_TIME = 0;
/** `Date()` answers the current time's `Date.prototype.toString`, which the realm does not format yet. */
const CALL_FORM_UNAVAILABLE = "Date called as a function needs Date.prototype.toString";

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

/** Construct a Date from evaluated arguments, copying a Date input by its private slot. */
export function dynamicDateConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const input = args[0];
  if (instr.kind !== "dyn.construct") return b.abort(instr, CALL_FORM_UNAVAILABLE, result);
  if (input === undefined) {
    const time = b.fresh();
    return [numberConst(FROZEN_CLOCK_TIME, time), realmCall("js.object.create-date", [time], result)];
  }
  if (args.length > 1) return dateOfArguments(b, { instr, args }, result);
  return b.kindChain(
    instr,
    input,
    result,
    (kind, r) => {
      const time = b.fresh();
      const create = realmCall("js.object.create-date", [time], r);
      if (kind === "number" || kind === "boolean" || kind === "null" || kind === "undefined")
        return [...b.toNumber(instr, input, time), create];
      const unsupported = (s: IrValueId) => b.abort(instr, "Date construction needs string parsing or ToPrimitive", s);
      if (!isOrdinaryObject(kind)) return unsupported(r);
      const date = b.fresh();
      return [
        ...b.selectorCall("js.object.has-brand", [input], REALM_BRAND.date, date),
        b.branch(
          date,
          (s) => [realmCall("js.object.date-time", [input], time), { ...create, result: s }],
          unsupported,
          r,
          CARRIER,
        ),
      ];
    },
    b.kinds.kindsOf(input),
    CARRIER,
  );
}

/** ThisTimeValue (§21.4.4): `access` of a Date receiver, else the TypeError, before any argument is coerced. */
function thisTimeValue(
  b: ObjectStaticBuilders,
  { instr, receiver, detached }: BuiltinCall,
  access: (result: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  return requireBrand(
    b,
    instr,
    receiver,
    receiverKinds(b, receiver, detached),
    REALM_BRAND.date,
    "this is not a Date object",
    access,
    result,
  );
}

/** The time value's own methods: read the slot, or (`setTime`) coerce the argument and store it. */
export function dateTimeMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: (typeof BUILTIN_RUNG_NAMES.dateTime)[number],
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  return thisTimeValue(
    b,
    call,
    (r) => {
      const time = b.fresh();
      if (name !== "setTime")
        return [realmCall("js.object.date-time", [receiver], time), b.intrinsic(instr, "js.number.box", [time], r)];
      const [coerce, number] = coercedArgument(b, instr, args[0]);
      return [
        ...coerce,
        realmCall("js.object.set-date-time", [receiver, number], time),
        b.intrinsic(instr, "js.number.box", [time], r),
      ];
    },
    result,
  );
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

/** `toISOString` (§21.4.4.36): the text of the time value's fields, or an invalid time's RangeError. */
function isoString(b: ObjectStaticBuilders, instr: IrInstr, time: IrValueId, result: IrValueId): IrInstr[] {
  const valid = b.fresh();
  const text = (r: IrValueId): IrInstr[] => {
    const parts = DATE_UTC_DEFAULTS.map(() => b.fresh());
    return [
      ...parts.flatMap((part, index) => component(b, time, DATE_COMPONENTS[index]!, part)),
      realmCall("js.object.date-iso-string", parts, r),
    ];
  };
  const invalid = (r: IrValueId) => rangeErrorAnswer(b, instr, "Invalid time value", r);
  return [booleanOf("f64.eq", time, time, valid), b.branch(valid, text, invalid, result, CARRIER)];
}

/** (#8154) A component getter (§21.4.4; local time is UTC), Annex B's `setYear` or (#8713) `toISOString`. */
export function dateFieldMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: DateFieldMethod,
  result: IrValueId,
): IrInstr[] {
  return thisTimeValue(
    b,
    call,
    (r) => {
      const [time, value] = [b.fresh(), b.fresh()];
      const read = realmCall("js.object.date-time", [call.receiver], time);
      if (name === DATE_TO_ISO_STRING) return [read, ...isoString(b, call.instr, time, r)];
      return [
        read,
        ...(name === DATE_SET_YEAR ? setYear(b, call, time, value) : getterValue(b, time, name, value)),
        b.intrinsic(call.instr, "js.number.box", [value], r),
      ];
    },
    result,
  );
}
