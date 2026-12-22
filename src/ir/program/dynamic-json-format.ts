// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8628) §25.5.2 JSON.stringify called with a replacer or a space: steps 4 to 8 read the two arguments into the
 * {@link Format} the serializer (`dynamic-json-stringify.ts`) carries.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { createDataElement, emptyArray, getIndex, lengthOfArrayLike } from "./dynamic-array-like.js";
import { isArrayValue } from "./dynamic-array-species.js";
import { INDEX, VALUE, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { forEachEqual, root, serialize, unwrapped } from "./dynamic-json-stringify.js";
import type { Format } from "./dynamic-json-text.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dataObject, operand, realmCall, wrapperKindChain } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { positions } from "./string-positions.js";

/** The longest gap (§25.5.2 steps 6 and 7). */
const MAX_GAP = 10;

const undefinedValue =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];

/** Step 4.b.ii.4 of the element `value` of a replacer list: the name it gives, or `undefined`. */
function listedName(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const none = undefinedValue(b, instr);
  const text =
    (kind: CarrierKind): Arm =>
    (r) => {
      const converted = b.fresh();
      return [...b.stringOf(instr, value, converted, [kind]), carried(converted, r)];
    };
  const isText = (kind: CarrierKind) => kind === "string" || kind === "number";
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (isText(kind)) return text(kind)(r);
    if (!IS_OBJECT[kind] || b.program.objects.wrappers.size === 0) return none(r);
    // A Number object is converted by its ToString, not by the Number it wraps.
    return wrapperKindChain(b, instr, value, (held, _data, s) => (isText(held) ? text(kind) : none)(s), r, CARRIER);
  };
  return b.kindChain(instr, value, result, arm, b.admitted, CARRIER);
}

/** PropertyList of the array `replacer`: the names of its elements, each once, in the order they first stand. */
const propertyList =
  (b: ObjectStaticBuilders, instr: IrInstr, replacer: IrValueId): Arm =>
  (list) => {
    const [length, zero] = [b.fresh(), b.fresh()];
    const count = b.slot("json names", INDEX);
    const append = (name: IrValueId, size: IrValueId): IrInstr[] => {
      const [one, next] = [b.fresh(), b.fresh()];
      return [
        ...createDataElement(b, list, size, name),
        numberConst(1, one),
        { kind: "binary", op: "f64.add", lhs: size, rhs: one, result: next, resultType: F64 },
        writeSlot(count, next),
      ];
    };
    /** What is still to append: the name, `undefined` once the list is found to hold it. */
    const pending = b.slot("json name", VALUE);
    const visit = (index: IrValueId): IrInstr[] => {
      const [element, name, size, nothing, fresh] = Array.from({ length: 5 }, b.fresh);
      const known = b.holds(instr, fresh, ["undefined"]);
      return [
        ...getIndex(b, replacer, index, element),
        ...listedName(b, instr, element, name),
        writeSlot(pending, name),
        readSlot(count, size),
        ...undefinedValue(b, instr)(nothing),
        ...forEachEqual(b, instr, list, size, name, [writeSlot(pending, nothing)]),
        readSlot(pending, fresh, CARRIER),
        ...known.instrs,
        statementIf(known.cond, [], append(fresh, size)),
      ];
    };
    return [
      ...emptyArray(b, list),
      ...lengthOfArrayLike(b, instr, replacer, length).instrs,
      numberConst(0, zero),
      writeSlot(count, zero),
      ...indexLoop(b, "json replacer", zero, length, visit),
    ];
  };

/** Step 4: the `replacer` argument as ReplacerFunction or as PropertyList, `undefined` for what it is not. */
function readReplacer(b: ObjectStaticBuilders, instr: IrInstr, argument: IrValueId) {
  const [replacer, names, array] = Array.from({ length: 3 }, b.fresh);
  const callable = b.callable(instr, argument);
  const none = undefinedValue(b, instr);
  const list: Arm = (r) => [
    ...isArrayValue(b, instr, argument, array),
    b.branch(array, propertyList(b, instr, argument), none, r, CARRIER),
  ];
  return {
    replacer,
    names,
    instrs: [
      ...callable.instrs,
      b.branch(callable.cond, (r) => [carried(argument, r)], none, replacer, CARRIER),
      b.branch(callable.cond, none, list, names, CARRIER),
    ],
  };
}

/** Steps 5 to 8: the gap of the `space` argument, a string of at most ten units, into `result`. */
function readSpace(b: ObjectStaticBuilders, instr: IrInstr, argument: IrValueId, result: IrValueId): IrInstr[] {
  const space = unwrapped(b, instr, argument);
  /** The first `count` units of `text`; the realm clamps the count to its length. */
  const start = (
    text: IrValueId,
    body: IrInstr[],
    count: (p: ReturnType<typeof positions>) => IrValueId,
    r: IrValueId,
  ) => {
    const p = positions(b.fresh, body);
    const [from, to] = [p.constant(0), count(p)];
    return [...body, realmCall("js.object.string-substring", [text, from, to], r)];
  };
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "string") return start(space.value, [], (p) => p.constant(MAX_GAP), r);
    const [text, carrier, number] = Array.from({ length: 3 }, b.fresh);
    const constant = (value: string, held: IrValueId) => [b.text(value, text), carried(text, held)];
    if (kind !== "number") return constant("", r);
    const body = [
      ...constant(" ".repeat(MAX_GAP), carrier),
      b.intrinsic(instr, "js.number.unbox", [space.value], number),
    ];
    return start(carrier, body, (p) => p.integer(number), r);
  };
  return [...space.instrs, ...b.kindChain(instr, space.value, result, arm, b.admitted, CARRIER)];
}

/** The `JSON.stringify` rung: Str of the first argument under `""`, in a new holder where the call passes a format. */
export function jsonStringify(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = operand(b, instr, args[0]);
  const { key, stack, instrs } = root(b);
  if (args.length < 2)
    return [...value.instrs, ...instrs, serialize(instr, value.value, key, value.value, { stack }, result)];
  const space = operand(b, instr, args[2]);
  const [gap, empty, indent, holder] = Array.from({ length: 4 }, b.fresh);
  const { replacer, names, instrs: read } = readReplacer(b, instr, args[1]!);
  const format: Format = { replacer, names, gap, indent };
  return [
    ...value.instrs,
    ...space.instrs,
    ...read,
    ...readSpace(b, instr, space.value, gap),
    b.text("", empty),
    carried(empty, indent),
    ...dataObject(b, [["", value.value]], holder),
    ...instrs,
    serialize(instr, value.value, key, holder, { stack, format }, result),
  ];
}
