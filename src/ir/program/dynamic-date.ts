// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  DATE_COMPONENT_GETTERS,
  DATE_COMPONENT_SETTERS,
  DATE_COMPONENTS,
  DATE_LEGACY_YEAR_BASE,
  DATE_LOCALE_TEXTS,
  DATE_PART_TEXTS,
  DATE_SET_YEAR,
  DATE_TO_ISO_STRING,
  type DateComponent,
  type DateComponentGetter,
  type DateComponentSetter,
  type DateFieldMethod,
  type DateLocaleText,
  type DatePartText,
} from "../../shared/contracts/date-components.js";
import { DATE_UTC_DEFAULTS } from "../../shared/contracts/date-utc.js";
import { CLOCK_NOW } from "../../shared/contracts/host-time.js";
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BUILTIN_RUNG_NAMES, REALM_BRAND } from "./builtin-prototype-keys.js";
import type { BuiltinCall, InPlaceCall } from "./builtin-method-algorithms.js";
import { branded, receiverKinds, requireBrand, type BrandBuilders } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  argumentCount,
  closureCall,
  rangeErrorAnswer,
  realmCall,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanOf, numberConst } from "./dynamic-value-types.js";
import { argumentString } from "./string-operands.js";

/** (#8154) The current time, which `new Date()` and `Date.now()` read. */
const currentTime = (result: IrValueId): IrInstr => realmCall(CLOCK_NOW, [], result);

/** A method's call, by its receiver and arguments alone. */
type DateCall = InPlaceCall & Pick<BuiltinCall, "argumentVector">;

/** The components a time value is made of, in `js.object.date-utc`'s operand order. */
const CALENDAR_COMPONENTS = DATE_COMPONENTS.slice(0, DATE_UTC_DEFAULTS.length);

/**
 * ToNumber of a call's leading arguments, which have already been evaluated, in order; `absent[i]` answers for one the
 * call did not pass. A call through a value counts its arguments at run time (`argumentVector`).
 */
function suppliedNumbers(
  b: ObjectStaticBuilders,
  { instr, args, argumentVector }: Pick<BuiltinCall, "args" | "argumentVector"> & { instr: IrInstr },
  absent: readonly ((result: IrValueId) => IrInstr[])[],
): [steps: IrInstr[], numbers: IrValueId[]] {
  const steps: IrInstr[] = [];
  const count = b.fresh();
  if (argumentVector !== undefined) steps.push(argumentCount(argumentVector, count));
  const numbers = absent.map((missing, index) => {
    const number = b.fresh();
    if (argumentVector === undefined) {
      const value = args[index];
      steps.push(...(value === undefined ? missing(number) : b.toNumber(instr, value, number)));
      return number;
    }
    const [position, present, value] = [b.fresh(), b.fresh(), b.fresh()];
    steps.push(
      numberConst(index, position),
      { kind: "binary", op: "f64.lt", lhs: position, rhs: count, result: present, resultType: BOOLEAN },
      b.branch(
        present,
        (r) => [closureCall(IR_CLOSURE_ARGUMENT, [argumentVector, position], value), ...b.toNumber(instr, value, r)],
        missing,
        number,
        F64,
      ),
    );
    return number;
  });
  return [steps, numbers];
}

const absentNumber = (value: number) => (result: IrValueId) => [numberConst(value, result)];

/** MakeDate and TimeClip of the calendar `parts`; `mapsShortYear`: MakeFullYear of the year. */
const calendarTime = (b: ObjectStaticBuilders, parts: readonly IrValueId[], mapsShortYear: boolean, r: IrValueId) =>
  b.selectorCall("js.object.date-utc", parts, Number(mapsShortYear), r);

/** The time of a call's calendar parts, `Date.UTC`'s and the Date constructor's. */
function dateCalendarTime(
  b: ObjectStaticBuilders,
  call: Parameters<typeof suppliedNumbers>[1],
  result: IrValueId,
): IrInstr[] {
  const [steps, parts] = suppliedNumbers(b, call, DATE_UTC_DEFAULTS.map(absentNumber));
  return [...steps, ...calendarTime(b, parts, true, result)];
}

/** (#7909) A call of the realm's `Date.now`: the current time. */
export function dateNow(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const time = b.fresh();
  return [currentTime(time), b.intrinsic(call.instr, "js.number.box", [time], result)];
}

export function dateUTC(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const time = b.fresh();
  return [...dateCalendarTime(b, call, time), b.intrinsic(call.instr, "js.number.box", [time], result)];
}

/** (#9258) §21.4.3.2 Date.parse: the time value that ToString of the first argument spells. */
export function dateParse(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [text, time] = [b.fresh(), b.fresh()];
  return [
    ...argumentString(b, instr, args[0], text),
    realmCall("js.object.date-parse", [text], time),
    b.intrinsic(instr, "js.number.box", [time], result),
  ];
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
  if (instr.kind !== "dyn.construct") return [currentTime(time), realmCall("js.object.date-to-string", [time], result)];
  const create = realmCall("js.object.create-date", [time], result);
  if (input === undefined) return [currentTime(time), create];
  if (args.length > 1) return dateOfArguments(b, { instr, args }, result);
  return [...valueTime(b, instr, input, time), create];
}

/**
 * (§21.4.2.1 step 4.b) The time value of `new Date(value)`'s one argument, into the f64 `result`: a Date's own (its
 * private slot), else that of its ToPrimitive (hint default): a String's parse, any other primitive's ToNumber. A
 * function's source text never parses, so without `@@toPrimitive` (no Symbol) a function takes the variant that reads
 * the text as NaN (`number`).
 */
function valueTime(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  return b.answeringProxies.kindChain(
    instr,
    value,
    result,
    (kind, r) => {
      if (kind === "string") return [realmCall("js.object.date-parse", [value], r)];
      if (!IS_OBJECT[kind]) return b.toNumber(instr, value, r, [kind]);
      const converted: Arm = (s) => {
        const hint = kind === "function" && !b.admitted.includes("symbol") ? "number" : "default";
        const primitive = b.primitiveOf(instr, value, hint, [kind]);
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
  b: BrandBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
  access: Arm,
  result: IrValueId,
): IrInstr[] => requireBrand(b, instr, receiver, kinds, REALM_BRAND.date, "this is not a Date object", access, result);

/** ThisTimeValue of a built-in call's receiver (`thisTimeValue`). */
const thisTimeValueOfCall = (
  b: BrandBuilders,
  { instr, receiver, detached }: InPlaceCall,
  access: Arm,
  result: IrValueId,
): IrInstr[] => thisTimeValue(b, instr, receiver, receiverKinds(b, receiver, detached), access, result);

/** The time value of the Date `receiver`, boxed: `getTime`'s and `valueOf`'s answer. */
const timeValue =
  (b: BrandBuilders, instr: IrInstr, receiver: IrValueId): Arm =>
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
  const { instr, receiver } = call;
  const setTime: Arm = (r) => {
    const [coerce, [number]] = suppliedNumbers(b, call, [absentNumber(NaN)]);
    const time = b.fresh();
    return [
      ...coerce,
      realmCall("js.object.set-date-time", [receiver, number!], time),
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
  b: BrandBuilders,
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
 * A setter (§21.4.4.20 on, Annex B §B.2.3.2) of the time value `time`, read before its arguments are coerced: MakeDate
 * of the numbers they give, from the setter's first component on, and the time's other components. An invalid time
 * counts as +0 where the year is set; any other setter then answers NaN and stores nothing. The stored, clipped time
 * into `result`.
 */
function setComponents(
  b: ObjectStaticBuilders,
  call: DateCall,
  time: IrValueId,
  name: DateComponentSetter | typeof DATE_SET_YEAR,
  result: IrValueId,
): IrInstr[] {
  const setter = name === DATE_SET_YEAR ? ({ first: "year", count: 1 } as const) : DATE_COMPONENT_SETTERS[name];
  const first = CALENDAR_COMPONENTS.indexOf(setter.first);
  const [valid, zero] = [b.fresh(), b.fresh()];
  const base = first === 0 ? b.fresh() : time;
  const kept = (part: DateComponent) => (r: IrValueId) => component(b, base, part, r);
  const [coerce, given] = suppliedNumbers(
    b,
    call,
    CALENDAR_COMPONENTS.slice(first, first + setter.count).map((part, i) => (i === 0 ? absentNumber(NaN) : kept(part))),
  );
  const store = (r: IrValueId): IrInstr[] => {
    const steps: IrInstr[] = [];
    const parts = CALENDAR_COMPONENTS.map((part, index) => {
      const number = given[index - first];
      if (number !== undefined) return number;
      const read = b.fresh();
      steps.push(...kept(part)(read));
      return read;
    });
    const updated = b.fresh();
    return [
      ...steps,
      ...calendarTime(b, parts, name === DATE_SET_YEAR, updated),
      realmCall("js.object.set-date-time", [call.receiver, updated], r),
    ];
  };
  const isValid = booleanOf("f64.eq", time, time, valid);
  if (first !== 0) return [...coerce, isValid, b.branch(valid, store, absentNumber(NaN), result, F64)];
  return [
    isValid,
    numberConst(0, zero),
    { kind: "select", condition: valid, whenTrue: time, whenFalse: zero, result: base, resultType: F64 },
    ...coerce,
    ...store(result),
  ];
}

/** `toISOString` (§21.4.4.36): the text of the time value, or an invalid time's RangeError. */
function isoString(b: ObjectStaticBuilders, instr: IrInstr, time: IrValueId, result: IrValueId): IrInstr[] {
  const valid = b.fresh();
  const text = (r: IrValueId) => [realmCall("js.object.date-iso-string", [time], r)];
  const invalid = (r: IrValueId) => rangeErrorAnswer(b, instr, "Invalid time value", r);
  return [booleanOf("f64.eq", time, time, valid), b.branch(valid, text, invalid, result, CARRIER)];
}

const isGetter = (name: DateFieldMethod): name is DateComponentGetter => name in DATE_COMPONENT_GETTERS;
const isPartText = (name: DateFieldMethod): name is DatePartText =>
  (DATE_PART_TEXTS as readonly DateFieldMethod[]).includes(name);
const isLocaleText = (name: DateFieldMethod): name is DateLocaleText =>
  (DATE_LOCALE_TEXTS as readonly DateFieldMethod[]).includes(name);

/**
 * (#8154, #8621) A component getter (§21.4.4; local time is UTC) or setter, Annex B's too, (#8713) `toISOString`, or
 * (#9406, #9605) a text of the day, the time of day or both, in UTC or as people of the United States write it.
 */
export function dateFieldMethod(
  b: ObjectStaticBuilders,
  call: DateCall,
  name: DateFieldMethod,
  result: IrValueId,
): IrInstr[] {
  return thisTimeValueOfCall(
    b,
    call,
    (r) => {
      const [time, value] = [b.fresh(), b.fresh()];
      const read = realmCall("js.object.date-time", [call.receiver], time);
      if (name === DATE_TO_ISO_STRING) return [read, ...isoString(b, call.instr, time, r)];
      if (isPartText(name))
        return [read, ...b.selectorCall("js.object.date-part-text", [time], DATE_PART_TEXTS.indexOf(name), r)];
      if (isLocaleText(name))
        return [read, ...b.selectorCall("js.object.date-locale-text", [time], DATE_LOCALE_TEXTS.indexOf(name), r)];
      return [
        read,
        ...(isGetter(name) ? getterValue(b, time, name, value) : setComponents(b, call, time, name, value)),
        b.intrinsic(call.instr, "js.number.box", [value], r),
      ];
    },
    result,
  );
}
