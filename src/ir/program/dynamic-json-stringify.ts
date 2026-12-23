// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8363) §25.5.2 JSON.stringify without a replacer or gap (the ES5 algorithm, §15.12.3), over the dynamic carrier.
 * SerializeJSONProperty (Str) of a value under its key is the program's one lifted function `JSON_SERIALIZE_HELPER`
 * (`to-primitive-variants.ts`), whose body {@link sharedJsonSerialize} writes; a nested array or object re-enters it
 * through an ordinary call, as Array.prototype.toString's join does (`dynamic-array-join.ts`). Quoting is the realm's
 * `js.object.json-quote`, the native QuoteJSONString body the legacy codec also uses (`json-bodies.ts`). A replacer
 * or gap is the run-time abort.
 */
import { REALM_BRAND } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, brandOfKind, type BuiltinCall, type Call } from "./builtin-method-algorithms.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { emptyArray, lengthOfArrayLike } from "./dynamic-array-like.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { INDEX, VALUE, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  callbackCall,
  getNamed,
  namedKey,
  operand,
  realmCall,
  typeError,
  typeErrorAnswer,
  wrapperKindChain,
} from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { gap } from "./dynamic-value-gap.js";
import { holdsFamily, namesUnheldSymbol, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, F64, STRING, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { forEachKey } from "./own-key-loop.js";
import { ownKeyList } from "./own-property-guards.js";
import { appendText, startText } from "./slot-instrs.js";
import { JSON_SERIALIZE_HELPER } from "./to-primitive-variants.js";
import { sharedCall } from "./shared-function-family.js";

const METHOD = "JSON.stringify";
/** The kinds Str answers: a JSON text, or `undefined` for a value without a representation. */
const SERIALIZED: readonly CarrierKind[] = ["string", "undefined"];
/** The realm's `Date.prototype.toJSON` has no body: its ToPrimitive of a Date is not written yet. */
const DATE_UNAVAILABLE = `${METHOD} of a Date needs Date.prototype.toJSON`;

/** A value after a step of Str, and the instructions that compute it. */
interface Step {
  readonly instrs: IrInstr[];
  readonly value: IrValueId;
}

/** Str(`key`, holder) of `value`, the property already read, with the `stack` of open containers: the helper's call. */
const serialize = (instr: IrInstr, value: IrValueId, key: IrValueId, stack: IrValueId, result: IrValueId): IrInstr =>
  sharedCall(instr, JSON_SERIALIZE_HELPER, [value, key, stack], result, CARRIER);

/** {@link serialize} into `text`, and the test `missing` of a value without a representation. */
function serialized(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, key: IrValueId, stack: IrValueId) {
  const text = b.fresh();
  b.kinds.learn(text, SERIALIZED);
  const missing = b.holds(instr, text, ["undefined"]);
  return { text, missing: missing.cond, instrs: [serialize(instr, value, key, stack, text), ...missing.instrs] };
}

/** The root's key, the empty string, and its stack of open containers, an empty realm array. */
function root(b: ObjectStaticBuilders) {
  const key = namedKey(b, "");
  const stack = b.fresh();
  return { key: key.key, stack, instrs: [...key.instrs, ...emptyArray(b, stack)] };
}

/**
 * Step 2 of Str: `value`, or where it is an object with a callable `toJSON`, that method's answer for `key`. The one
 * built-in `toJSON`, `Date.prototype`'s, is known by identity where the program holds Dates: the realm's function
 * object has no body the dispatcher could call, so it is the named run-time abort.
 */
function throughToJson(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, key: IrValueId): Step {
  const object = holdsObject(b, instr, value);
  if (object.known === false) return { instrs: [], value };
  const [method, converted] = [b.fresh(), b.fresh()];
  const callable = b.callable(instr, method);
  const read = getNamed(b, value, "toJSON", method);
  const itself: Arm = (r) => [carried(value, r)];
  const source: Arm = (r) => callbackCall(b, instr, METHOD, method, value, [key], r);
  const date = () =>
    identityTest(b, instr, realmMethodId("Date.prototype", "toJSON"), method, (r) =>
      b.abort(instr, DATE_UNAVAILABLE, r),
    );
  const invoke = builtinMethodChain(b, holdsFamily(b.program, "date") ? [date] : [], source, CARRIER);
  const called: Arm = (r) => [
    ...read.instrs,
    read.get,
    ...callable.instrs,
    b.branch(callable.cond, invoke, itself, r, CARRIER),
  ];
  return { value: converted, instrs: [...object.instrs, b.branch(object.cond, called, itself, converted, CARRIER)] };
}

/** Step 4 of Str: a Number, String, Boolean or BigInt object is its primitive (ToNumber, ToString, the data). */
function unwrapped(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId): Step {
  const object = holdsObject(b, instr, value);
  if (b.program.objects.wrappers.size === 0 || object.known === false) return { instrs: [], value };
  const primitive = b.fresh();
  // The conversions run on the object `value`: only ToNumber's and ToString's object arms are written.
  const arm = (kind: CarrierKind, data: IrValueId, r: IrValueId): IrInstr[] => {
    if (kind === "boolean" || kind === "bigint") return [carried(data, r)];
    if (kind !== "number" && kind !== "string") return [carried(value, r)];
    const converted = b.fresh();
    return kind === "number"
      ? [...b.toNumber(instr, value, converted, ["object"]), b.intrinsic(instr, "js.number.box", [converted], r)]
      : [...b.stringOf(instr, value, converted, ["object"]), carried(converted, r)];
  };
  const ofWrapper: Arm = (r) => wrapperKindChain(b, instr, value, arm, r, CARRIER);
  return {
    value: primitive,
    instrs: [...object.instrs, b.branch(object.cond, ofWrapper, (r) => [carried(value, r)], primitive, CARRIER)],
  };
}

/** The carrier of the string `value`, into `result`. */
function literal(b: ObjectStaticBuilders, value: string, result: IrValueId): IrInstr[] {
  const text = b.fresh();
  return [b.text(value, text), carried(text, result)];
}

/** Steps 5 to 10 of Str: the JSON text of `value`, of `kind`, or `undefined` for a value without one. */
function ofKind(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  kind: CarrierKind,
  stack: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const converted = (held: CarrierKind) => (r: IrValueId) => {
    const text = b.fresh();
    return [...b.stringOf(instr, value, text, [held]), carried(text, r)];
  };
  switch (kind) {
    case "null":
      return literal(b, "null", result);
    case "boolean":
      return converted(kind)(result);
    case "string":
      return [realmCall("js.object.json-quote", [value], result)];
    case "number": {
      const [number, difference, zero, finite] = Array.from({ length: 4 }, b.fresh);
      // x − x is 0 for a finite x alone; NaN and the infinities have no representation but `null`.
      return [
        b.intrinsic(instr, "js.number.unbox", [value], number),
        { kind: "binary", op: "f64.sub", lhs: number, rhs: number, result: difference, resultType: F64 },
        numberConst(0, zero),
        booleanOf("f64.eq", difference, zero, finite),
        b.branch(finite, converted(kind), (r) => literal(b, "null", r), result, CARRIER),
      ];
    }
    case "bigint":
      return typeErrorAnswer(b, instr, "Do not know how to serialize a BigInt", result);
    case "undefined":
    case "function":
    case "symbol":
      return [b.intrinsic(instr, "js.value.undefined", [], result)];
    default:
      return ofObject(b, instr, value, kind, stack, result);
  }
}

/** The text a container accumulates in a carrier slot, with the count of its members for the `,` between them. */
function accumulator(b: ObjectStaticBuilders, instr: IrInstr) {
  const output = b.slot("json output", VALUE);
  const members = b.slot("json members", INDEX);
  /** The string `text`, or the constant, appended. */
  const append = (text: IrValueId | string): IrInstr[] => {
    if (typeof text !== "string") return appendText(b, instr, output, text);
    const constant = b.fresh();
    return [b.text(text, constant), ...appendText(b, instr, output, constant)];
  };
  return {
    append,
    /** The string the carrier `value` holds, appended. */
    piece: (value: IrValueId): IrInstr[] => {
      const text = b.fresh();
      return [b.intrinsic(instr, "js.value.as_string", [value], text), ...append(text)];
    },
    /** The text opened with `bracket`, no member yet. */
    open: (bracket: string): IrInstr[] => {
      const [text, zero] = [b.fresh(), b.fresh()];
      return [b.text(bracket, text), ...startText(b, output, text), numberConst(0, zero), writeSlot(members, zero)];
    },
    /** `pieces` as the next member: after a `,` past the first. */
    member: (pieces: IrInstr[]): IrInstr[] => {
      const [count, zero, nonfirst, one, next] = Array.from({ length: 5 }, b.fresh);
      return [
        readSlot(members, count),
        numberConst(0, zero),
        booleanOf("f64.lt", zero, count, nonfirst),
        statementIf(nonfirst, append(",")),
        ...pieces,
        numberConst(1, one),
        { kind: "binary", op: "f64.add", lhs: count, rhs: one, result: next, resultType: F64 },
        writeSlot(members, next),
      ];
    },
    /** The accumulated text, into `result`. */
    read: (result: IrValueId): IrInstr => readSlot(output, result, CARRIER),
  };
}
type Accumulator = ReturnType<typeof accumulator>;

/**
 * `object` pushed on `stack` after the TypeError of a cycle (it is one of the containers the stack holds open), and
 * the pop that closes it. The stack is written through the ordinary paths (a define, a set of `length`): the realm's
 * array tail fast paths answer a miss without mutating once a program puts an index on %Array.prototype%.
 */
function opened(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, stack: IrValueId) {
  const [depth, zero, boxed, set] = Array.from({ length: 4 }, b.fresh);
  const length = lengthOfArrayLike(b, instr, stack, depth);
  const compare = (index: IrValueId): IrInstr[] => {
    const [open, same] = Array.from({ length: 2 }, b.fresh);
    return [
      ...getIndex(b, stack, index, open),
      b.intrinsic(instr, "js.value.strict_eq", [open, object], same),
      statementIf(same, typeError({ ...b, carrier: CARRIER }, "Converting circular structure to JSON")),
    ];
  };
  return {
    instrs: [
      ...length.instrs,
      numberConst(0, zero),
      ...indexLoop(b, "json depth", zero, depth, compare),
      createIndex(stack, depth, object),
    ],
    // The stack's own writable `length`: the set succeeds.
    close: [
      b.intrinsic(instr, "js.number.box", [depth], boxed),
      realmCall("js.object.set", [stack, length.key, boxed, stack], set),
    ],
  };
}

/**
 * JA step 8 (§15.12.3) for the element at `index` of `array`, appended to `text`: Str of it, or `null` where it has no
 * representation (a hole, `undefined`, a function), since an array's positions must keep.
 */
const element =
  (b: ObjectStaticBuilders, instr: IrInstr, text: Accumulator, array: IrValueId, stack: IrValueId) =>
  (index: IrValueId): IrInstr[] => {
    const [indexText, key, value, shown] = Array.from({ length: 4 }, b.fresh);
    const str = serialized(b, instr, value, key, stack);
    return [
      // A `toJSON` receives the index as its text.
      { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [index], result: indexText, resultType: STRING },
      carried(indexText, key),
      ...getIndex(b, array, index, value),
      ...str.instrs,
      b.branch(
        str.missing,
        (r) => [b.text("null", r)],
        (r) => [b.intrinsic(instr, "js.value.as_string", [str.text], r)],
        shown,
      ),
      ...text.member(text.append(shown)),
    ];
  };

/**
 * JO step 8 (§15.12.3) for `key`, an own enumerable name of `object`, appended to `text`: the quoted key, `:` and Str
 * of the value, or nothing where the value has no representation.
 */
const property =
  (b: ObjectStaticBuilders, instr: IrInstr, text: Accumulator, object: IrValueId, stack: IrValueId) =>
  (key: IrValueId): IrInstr[] => {
    const [value, quoted] = Array.from({ length: 2 }, b.fresh);
    const str = serialized(b, instr, value, key, stack);
    const member = text.member([
      realmCall("js.object.json-quote", [key], quoted),
      ...text.piece(quoted),
      ...text.append(":"),
      ...text.piece(str.text),
    ]);
    return [
      realmCall("js.object.get", [object, key, object], value),
      ...str.instrs,
      statementIf(str.missing, [], member),
    ];
  };

/**
 * JA (§25.5.2.6) of an object with the Array brand, else JO (§25.5.2.5), of `object` (of `kind`), into `result`:
 * after the cycle check, with the object open on `stack` while its members serialize.
 */
function container(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  stack: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const text = accumulator(b, instr);
  const array = b.fresh();
  const elements = (): IrInstr[] => {
    const [length, zero] = Array.from({ length: 2 }, b.fresh);
    return [
      ...text.open("["),
      ...lengthOfArrayLike(b, instr, object, length).instrs,
      numberConst(0, zero),
      ...indexLoop(b, "json index", zero, length, element(b, instr, text, object, stack)),
      ...text.append("]"),
    ];
  };
  const names = ownKeyList(b, instr, b.program, object, "js.object.own-enumerable-names");
  const properties = (): IrInstr[] => [
    ...text.open("{"),
    ...forEachKey(b, instr, "json key", names, property(b, instr, text, object, stack)),
    ...text.append("}"),
  ];
  const open = opened(b, instr, object, stack);
  return [
    ...open.instrs,
    ...arrayBrandOfKind(b, object, kind)(array),
    statementIf(array, elements(), properties()),
    ...open.close,
    text.read(result),
  ];
}

/** The JSON text of `object`, of `kind`: (#8360) a raw JSON object's own, else its {@link container}'s. */
function ofObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  stack: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const members: Arm = (r) => container(b, instr, object, kind, stack, r);
  if (!b.program.objects.rawJson) return members(result);
  const raw = b.fresh();
  const itsText: Arm = (r) => {
    const text = getNamed(b, object, "rawJSON", r);
    return [...text.instrs, text.get];
  };
  return [...brandOfKind(b, object, kind, REALM_BRAND.rawJson)(raw), b.branch(raw, itsText, members, result, CARRIER)];
}

/** `JSON_SERIALIZE_HELPER(value, key, stack)`, the shared function's body: Str of `value` under `key`. */
export function sharedJsonSerialize(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [value, key, stack] = instr.args as [IrValueId, IrValueId, IrValueId];
  const converted = throughToJson(b, instr, value, key);
  const primitive = unwrapped(b, instr, converted.value);
  const arm = (kind: CarrierKind, r: IrValueId) => ofKind(b, instr, primitive.value, kind, stack, r);
  return [
    ...converted.instrs,
    ...primitive.instrs,
    ...b.kindChain(instr, primitive.value, instr.result!, arm, b.admitted, CARRIER),
  ];
}

/**
 * The `JSON.stringify` rung (a call through a value): Str("", holder) of the first argument, with a replacer and a
 * space that are `undefined` or `null` (§15.12.3 steps 4 and 6 apply neither); any other is the run-time abort.
 */
export function jsonStringify(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = operand(b, instr, args[0]);
  const plain: Arm = (r) => {
    const { key, stack, instrs } = root(b);
    return [...instrs, serialize(instr, value.value, key, stack, r)];
  };
  const unsupported: Arm = (r) => b.abort(instr, `${METHOD} with a replacer or space`, r);
  const extras = args.slice(1, 3).map((extra) => b.holds(instr, extra, ["undefined", "null"]));
  const body = extras.reduceRight(
    (inner: Arm, extra): Arm =>
      (r) => [...extra.instrs, b.branch(extra.cond, inner, unsupported, r, CARRIER)],
    plain,
  );
  return [...value.instrs, ...body(result)];
}

/**
 * One-argument `JSON.stringify(v)` (`dyn.json_stringify`) into its string result. The operation answers a string, so
 * a value without a representation (`undefined`) is the run-time abort. The serializer converts objects, so a program
 * that names `Symbol` without holding the realm's refuses here, in the calling function: no function owns a refusal of
 * the shared helper's body.
 */
export function dynamicJsonStringify(
  b: ObjectStaticBuilders,
  instr: Extract<IrInstr, { kind: "dyn.json_stringify" }>,
): IrInstr[] {
  if (namesUnheldSymbol(b.program.objects)) gap(`${METHOD} in a program that names 'Symbol'`);
  const { key, stack, instrs } = root(b);
  const str = serialized(b, instr, instr.value, key, stack);
  return [
    ...instrs,
    ...str.instrs,
    b.branch(
      str.missing,
      (r) => b.abortText(instr, `${METHOD} of a value without a JSON representation`, r),
      (r) => [b.intrinsic(instr, "js.value.as_string", [str.text], r)],
      instr.result!,
      STRING,
    ),
  ];
}
