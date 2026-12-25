// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8363) The serializer of §25.5.2 JSON.stringify over the dynamic carrier. SerializeJSONProperty (Str) of a value under
 * its key is a lifted function of the program (`to-primitive-variants.ts`), whose body {@link sharedJsonSerialize} writes;
 * a nested array or object re-enters it through an ordinary call, as Array.prototype.toString's join does
 * (`dynamic-array-join.ts`). (#8628) There are two: `JSON_SERIALIZE_HELPER`, and `JSON_FORMAT_HELPER` with the call's
 * replacer and gap (`dynamic-json-format.ts`), which a program that only calls `JSON.stringify(v)` does not hold. Quoting is
 * the realm's `js.object.json-quote`, the native QuoteJSONString body the legacy codec also uses (`json-bodies.ts`).
 */
import { REALM_BRAND } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { brandOfKind, type Call } from "./builtin-method-algorithms.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { emptyArray, lengthOfArrayLike } from "./dynamic-array-like.js";
import { isArrayValue } from "./dynamic-array-species.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { INDEX, VALUE, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import { UNPINNED_KEY, unlessUnpinned } from "./dynamic-member-access.js";
import { getV, primitiveBase } from "./dynamic-member-reads.js";
import { getNamedOf, objectOperation } from "./dynamic-object-operations.js";
import { ownPropertyKeys, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  callbackCall,
  getNamed,
  namedKey,
  realmCall,
  typeError,
  typeErrorAnswer,
  wrapperKindChain,
} from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, F64, STRING, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import {
  accumulator,
  formatOf,
  formatOperands,
  layout,
  type Accumulator,
  type Format,
  type State,
} from "./dynamic-json-text.js";
import { forEachKey } from "./own-key-loop.js";
import { mayBeProxy } from "./proxy-target-checks.js";
import { sharedCall } from "./shared-function-family.js";
import { JSON_FORMAT_HELPER, JSON_SERIALIZE_HELPER } from "./to-primitive-variants.js";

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

/** Str(`key`, the state's holder) of `value`, the property already read: the helper's call. */
export function serialize(
  instr: IrInstr,
  value: IrValueId,
  key: IrValueId,
  { stack, format }: State,
  result: IrValueId,
): IrInstr {
  const operands = [value, key, stack];
  if (format === undefined) return sharedCall(instr, JSON_SERIALIZE_HELPER, operands, result, CARRIER);
  return sharedCall(instr, JSON_FORMAT_HELPER, [...operands, ...formatOperands(format)], result, CARRIER);
}

/** {@link serialize} into `text`, and the test `missing` of a value without a representation. */
function serialized(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, key: IrValueId, state: State) {
  const text = b.fresh();
  b.kinds.learn(text, SERIALIZED);
  const missing = b.holds(instr, text, ["undefined"]);
  return {
    text,
    missing: missing.cond,
    instrs: [serialize(instr, value, key, state, text), ...missing.instrs],
  };
}

/** The root's key, the empty string, and its stack of open containers, an empty realm array. */
export function root(b: ObjectStaticBuilders) {
  const key = namedKey(b, "");
  const stack = b.fresh();
  return { key: key.key, stack, instrs: [...key.instrs, ...emptyArray(b, stack)] };
}

/**
 * Step 2 of Str: `value`, or where it is an object or (#9046) a BigInt with a callable `toJSON`, that method's answer
 * for `key`. The one built-in `toJSON`, `Date.prototype`'s, is known by identity where the program holds Dates: the
 * realm's function object has no body the dispatcher could call, so it is the named run-time abort.
 */
function throughToJson(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, key: IrValueId): Step {
  const [method, converted] = [b.fresh(), b.fresh()];
  const callable = b.callable(instr, method);
  const read = getNamedOf(b, value, "toJSON", method);
  const readsBigInt = b.admitted.includes("bigint") && primitiveBase(b.memberAccess, "bigint") !== undefined;
  const reads = b.holds(instr, value, [...objectKinds(b.admitted), ...(readsBigInt ? (["bigint"] as const) : [])]);
  if (reads.known === false) return { instrs: [], value };
  const itself: Arm = (r) => [carried(value, r)];
  const source: Arm = (r) => callbackCall(b, instr, METHOD, method, value, [key], r);
  const date = () =>
    identityTest(b, instr, realmMethodId("Date.prototype", "toJSON"), method, (r) =>
      b.abort(instr, DATE_UNAVAILABLE, r),
    );
  const invoke = builtinMethodChain(b, holdsFamily(b.program, "date") ? [date] : [], source, CARRIER);
  const called: Arm = (r) => [
    ...read.instrs,
    ...(readsBigInt ? getV(b, instr, value, { key: read.key, name: "toJSON" }, ["bigint"], method) : [read.get]),
    ...callable.instrs,
    b.branch(callable.cond, invoke, itself, r, CARRIER),
  ];
  return { value: converted, instrs: [...reads.instrs, b.branch(reads.cond, called, itself, converted, CARRIER)] };
}

/** (#8628) Step 3 of Str: ReplacerFunction's answer for `key` and `value`, called on the `holder`; `value` without one. */
function replaced(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  key: IrValueId,
  { holder, replacer }: Format,
): Step {
  const result = b.fresh();
  const absent = b.holds(instr, replacer, ["undefined"]);
  const call: Arm = (r) => callbackCall(b, instr, METHOD, replacer, holder, [key, value], r);
  return {
    value: result,
    instrs: [...absent.instrs, b.branch(absent.cond, (r) => [carried(value, r)], call, result, CARRIER)],
  };
}

/**
 * Step 4 of Str, and of the space (§25.5.2 step 5): a Number, String, Boolean or BigInt object is its primitive
 * (ToNumber, ToString, the data).
 */
export function unwrapped(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId): Step {
  const object = holdsObject(b, instr, value);
  if (b.program.objects.wrappers.size === 0 || object.known === false) return { instrs: [], value };
  const primitive = b.fresh();
  // The conversions run on the object `value`: only ToNumber's and ToString's object arms are written.
  const arm = (kind: CarrierKind, data: IrValueId, r: IrValueId): IrInstr[] => {
    if (kind === "boolean" || kind === "bigint") return [carried(data, r)];
    if (kind !== "number" && kind !== "string") return [carried(value, r)];
    if (kind === "string") return textOfKind(b, instr, value, "object")(r);
    const converted = b.fresh();
    return [...b.toNumber(instr, value, converted, ["object"]), b.intrinsic(instr, "js.number.box", [converted], r)];
  };
  const ofWrapper: Arm = (r) => wrapperKindChain(b, instr, value, arm, r, CARRIER);
  return {
    value: primitive,
    instrs: [...object.instrs, b.branch(object.cond, ofWrapper, (r) => [carried(value, r)], primitive, CARRIER)],
  };
}

/** The carrier of the string `value`, into `result`. */
export function literal(b: ObjectStaticBuilders, value: string, result: IrValueId): IrInstr[] {
  const text = b.fresh();
  return [b.text(value, text), carried(text, result)];
}

/** The carrier of ToString(`value`), a value of `kind`. */
export const textOfKind =
  (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, kind: CarrierKind): Arm =>
  (r) => {
    const text = b.fresh();
    return [...b.stringOf(instr, value, text, [kind]), carried(text, r)];
  };

/** `value` as a value of `kind` alone. */
function ofKnownKind(b: ObjectStaticBuilders, value: IrValueId, kind: CarrierKind): Step {
  const known = b.fresh();
  b.kinds.learn(known, [kind]);
  return { value: known, instrs: [carried(value, known)] };
}

/** Steps 5 to 10 of Str: the JSON text of `value`, of `kind`, or `undefined` for a value without one. */
function ofKind(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  kind: CarrierKind,
  state: State,
  result: IrValueId,
): IrInstr[] {
  const none: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  switch (kind) {
    case "null":
      return literal(b, "null", result);
    case "boolean":
      return textOfKind(b, instr, value, kind)(result);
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
        b.branch(finite, textOfKind(b, instr, value, kind), (r) => literal(b, "null", r), result, CARRIER),
      ];
    }
    case "bigint":
      return typeErrorAnswer(b, instr, "Do not know how to serialize a BigInt", result);
    case "undefined":
    case "function":
    case "symbol":
      return none(result);
    case "proxy": {
      const proxy = ofKnownKind(b, value, kind);
      const callable = b.callable(instr, value);
      const container: Arm = (r) => [...proxy.instrs, ...containerText(b, instr, proxy.value, state, r)];
      return [...callable.instrs, b.branch(callable.cond, none, container, result, CARRIER)];
    }
    default: {
      const object = ofKnownKind(b, value, kind);
      return [...object.instrs, ...ofObject(b, instr, object.value, kind, state, result)];
    }
  }
}

/** `found` for each element of the realm array `list`, of `length`, that is `value` (IsStrictlyEqual). */
export function forEachEqual(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  list: IrValueId,
  length: IrValueId,
  value: IrValueId,
  found: IrInstr[],
): IrInstr[] {
  const zero = b.fresh();
  return [
    numberConst(0, zero),
    ...indexLoop(b, "json search", zero, length, (index) => {
      const [element, same] = [b.fresh(), b.fresh()];
      return [
        ...getIndex(b, list, index, element),
        b.intrinsic(instr, "js.value.strict_eq", [element, value], same),
        statementIf(same, found),
      ];
    }),
  ];
}

/**
 * `object` pushed on `stack` after the TypeError of a cycle (it is one of the containers the stack holds open), and
 * the pop that closes it. The stack is written through the ordinary paths (a define, a set of `length`): the realm's
 * array tail fast paths answer a miss without mutating once a program puts an index on %Array.prototype%.
 */
function opened(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, stack: IrValueId) {
  const [depth, boxed, set] = Array.from({ length: 3 }, b.fresh);
  const length = lengthOfArrayLike(b, instr, stack, depth);
  const cycle = typeError({ ...b, carrier: CARRIER }, "Converting circular structure to JSON");
  return {
    instrs: [
      ...length.instrs,
      ...forEachEqual(b, instr, stack, depth, object, cycle),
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
  (b: ObjectStaticBuilders, instr: IrInstr, text: Accumulator, array: IrValueId, state: State) =>
  (index: IrValueId): IrInstr[] => {
    const [indexText, key, value, shown] = Array.from({ length: 4 }, b.fresh);
    const str = serialized(b, instr, value, key, state);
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
 * JO step 8 (§15.12.3) for `key`, a name of `object` to serialize, appended to `text`: the quoted key, `:` and Str of
 * the value, or nothing where the value has no representation.
 */
const property =
  (b: ObjectStaticBuilders, instr: IrInstr, text: Accumulator, object: IrValueId, state: State) =>
  (key: IrValueId): IrInstr[] => {
    const [value, quoted] = Array.from({ length: 2 }, b.fresh);
    const read: Arm = (r) => [objectOperation(b, "get", [object, key, object], r)];
    // A replacer's list may name a member that is no own one, also one the realm does not hold; a proxy's [[Get]] stops
    // at one itself.
    const unheld: Arm = (r) => b.abort(instr, UNPINNED_KEY, r);
    const str = serialized(b, instr, value, key, state);
    const member = text.member([
      realmCall("js.object.json-quote", [key], quoted),
      ...text.piece(quoted),
      ...text.append(text.colon),
      ...text.piece(str.text),
    ]);
    return [
      ...(state.format === undefined || mayBeProxy(b, object)
        ? read(value)
        : unlessUnpinned(b.memberAccess, object, key, "read", read, unheld, value, CARRIER)),
      ...str.instrs,
      statementIf(str.missing, [], member),
    ];
  };

/**
 * JA (§25.5.2.6) where IsArray(`object`), else JO (§25.5.2.5), of an object or a proxy, into `result`:
 * after the cycle check, with the object open on `stack` while its members serialize.
 */
function containerText(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  state: State,
  result: IrValueId,
): IrInstr[] {
  const { stack, format } = state;
  const lines = format === undefined ? undefined : layout(b, instr, object, stack, format);
  const inside = lines?.state ?? state;
  const text = accumulator(b, instr, lines);
  const array = b.fresh();
  const elements = (): IrInstr[] => {
    const [length, zero] = Array.from({ length: 2 }, b.fresh);
    return [
      ...text.open("["),
      ...lengthOfArrayLike(b, instr, object, length).instrs,
      numberConst(0, zero),
      ...indexLoop(b, "json index", zero, length, element(b, instr, text, object, inside)),
      ...text.close("]"),
    ];
  };
  const own = ownPropertyKeys(b, instr, object, "js.object.own-enumerable-names");
  const listed =
    (names: IrValueId): Arm =>
    (r) => {
      const absent = b.holds(instr, names, ["undefined"]);
      return [...absent.instrs, b.branch(absent.cond, own, (s) => [carried(names, s)], r, CARRIER)];
    };
  const names = format === undefined ? own : listed(format.names);
  const properties = (): IrInstr[] => [
    ...text.open("{"),
    ...forEachKey(b, instr, "json key", names, property(b, instr, text, object, inside)),
    ...text.close("}"),
  ];
  const open = opened(b, instr, object, stack);
  return [
    ...open.instrs,
    ...(lines?.instrs ?? []),
    ...isArrayValue(b, instr, object, array),
    statementIf(array, elements(), properties()),
    ...open.close,
    text.read(result),
  ];
}

/** The JSON text of `object`, of `kind`: (#8360) a raw JSON object's own, else its {@link containerText}'s. */
function ofObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  state: State,
  result: IrValueId,
): IrInstr[] {
  const members: Arm = (r) => containerText(b, instr, object, state, r);
  if (!b.program.objects.rawJson) return members(result);
  const raw = b.fresh();
  const itsText: Arm = (r) => {
    const text = getNamed(b, object, "rawJSON", r);
    return [...text.instrs, text.get];
  };
  return [...brandOfKind(b, object, kind, REALM_BRAND.rawJson)(raw), b.branch(raw, itsText, members, result, CARRIER)];
}

/** The body of `JSON_SERIALIZE_HELPER` and `JSON_FORMAT_HELPER`: Str of its operands ({@link serialize}). */
export function sharedJsonSerialize(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [value, key, stack, ...rest] = instr.args as [IrValueId, IrValueId, IrValueId, ...IrValueId[]];
  const format = rest.length === 0 ? undefined : formatOf(rest);
  const converted = throughToJson(b, instr, value, key);
  const answered = format === undefined ? undefined : replaced(b, instr, converted.value, key, format);
  const primitive = unwrapped(b, instr, (answered ?? converted).value);
  const state: State = { stack, format };
  const arm = (kind: CarrierKind, r: IrValueId) => ofKind(b, instr, primitive.value, kind, state, r);
  return [
    ...converted.instrs,
    ...(answered?.instrs ?? []),
    ...primitive.instrs,
    ...b.answeringProxies.kindChain(instr, primitive.value, instr.result!, arm, b.admitted, CARRIER),
  ];
}

/**
 * `JSON.stringify(value)` without a replacer and a space: its string, or `undefined`. (#9239) An object is written by the
 * realm at once where it is plain data; the realm answers null for any other.
 */
export function jsonText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const general: Arm = (r) => {
    const { key, stack, instrs } = root(b);
    return [...instrs, serialize(instr, value, key, { stack }, r)];
  };
  const object = holdsObject(b, instr, value);
  if (object.known === false) return general(result);
  const plain = b.fresh();
  b.kinds.learn(plain, ["string", "null"]);
  const missing = b.holds(instr, plain, ["null"]);
  return [
    realmCall("js.object.json-plain-text", [value], plain),
    ...missing.instrs,
    b.branch(missing.cond, general, (r) => [carried(plain, r)], result, CARRIER),
  ];
}

/** One-argument `JSON.stringify(v)` (`dyn.json_stringify`): {@link jsonText}. */
export function dynamicJsonStringify(
  b: ObjectStaticBuilders,
  instr: Extract<IrInstr, { kind: "dyn.json_stringify" }>,
): IrInstr[] {
  b.kinds.learn(instr.result!, SERIALIZED);
  return jsonText(b, instr, instr.value, instr.result!);
}
