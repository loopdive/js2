// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The dynamic-value legalization of the recognised `Object` statics (`src/ir/realm-static-call.ts`): the
 * front end emits one helper call per static over its arguments as carriers, already evaluated in source order and
 * padded with `undefined` to the catalog's length; this module writes the specification's steps that precede the
 * realm's descriptor bodies (`object-static-bodies.ts`): each argument's kind test (a TypeError for a primitive) and
 * ToPropertyKey (the program's own ToString, which can call a key's `toString`), in the specification's order.
 * (#7580) The same algorithm answers a call through the realm's static as a value (`objectStaticTest`).
 */
import type { IrInstr, IrSlotDef, IrValueId } from "../core/nodes.js";
import { numberConst } from "./dynamic-value-types.js";
import type { NativeObjectStatic } from "../../runtime/contracts/native-realm-catalog.js";
import { OWN_KEY_LIST_STATICS } from "../runtime/contracts/manifest.js";
import { isArrayIndexKey, isRealmCatalogKey, nativeObjectStatic, objectStaticId } from "./builtin-prototype-keys.js";
import { TO_OBJECT, realmCall, typeErrorAnswer, typeErrorThen } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm, type ChainBuilders } from "./dynamic-value-chains.js";
import { identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { heldPrototype } from "./dynamic-member-reads.js";
import { ownPropertyOfKind, unlessStringObject, unlessUnheldOwnKey } from "./own-property-guards.js";
import { constantArgumentOf, constantOperandOf } from "./dynamic-member-access.js";
import {
  MEMBER_ACCESS_ARM,
  article,
  holdsFamily,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";

const HELPER_PREFIX = "__ir_object_static:";
/** The front end's helper symbol for `Object.<name>`. */
export const objectStaticHelper = (name: NativeObjectStatic): string => HELPER_PREFIX + name;
/** The static a helper symbol names, if it is one. */
export function objectStaticOfHelper(symbol: string): NativeObjectStatic | undefined {
  return symbol.startsWith(HELPER_PREFIX) ? nativeObjectStatic(symbol.slice(HELPER_PREFIX.length))?.name : undefined;
}

/** The legalization's builders, with its ToString (`stringOf`, ToPropertyKey here). */
export type ObjectStaticBuilders = ChainBuilders & {
  /** A fresh slot of the function being legalized, named `name`: a loop's index or accumulator. */
  readonly slot: (name: string, type: IrSlotDef["type"]) => number;
  /** `held`: the kinds `value` may hold, where fewer than its own (one arm of a kind chain). */
  readonly stringOf: (instr: IrInstr, value: IrValueId, result: IrValueId, held?: readonly CarrierKind[]) => IrInstr[];
  readonly toNumber: (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
  /** (#7561) What the program allows its values (the wrapper kinds it can hold). */
  readonly program: LegalizationProgram;
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
};
type Call = Extract<IrInstr, { kind: "call" }>;

/** The kinds the kernel's own-property roles serve: an ordinary object and a function object. */
const served = (kind: CarrierKind): boolean =>
  MEMBER_ACCESS_ARM[kind] === "object" || MEMBER_ACCESS_ARM[kind] === "function";

/** The second argument gives a named own-property operation a key to pin at the call site. */
export function hasConstantObjectStaticKey(
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  args: readonly IrValueId[],
): boolean {
  const key = args[1];
  return key !== undefined && constantArgumentOf(definitions, key) !== undefined;
}

/**
 * ToPropertyKey (§7.1.19) of `value`, or of the constant `known`, as a carrier into `key`: (#7934) a Symbol is its own
 * key, any other value its ToString. Literal strings stay visible to the realm's own-property requirement analysis.
 */
export function toPropertyKey(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  key: IrValueId,
  known: string | undefined = constantArgumentOf(b.definitions, value),
): IrInstr[] {
  const named = (kinds: readonly CarrierKind[] | undefined) => (r: IrValueId) => {
    const text = b.fresh();
    return [...(known === undefined ? b.stringOf(instr, value, text, kinds) : [b.text(known, text)]), carried(text, r)];
  };
  const kinds = b.kinds.kindsOf(value);
  const strings = kinds.filter((kind) => kind !== "symbol");
  if (known !== undefined || strings.length === kinds.length) return named(undefined)(key);
  if (strings.length === 0) return [carried(value, key)];
  const symbol = b.fresh();
  return [
    ...b.anyKind(instr, ["symbol"], value, symbol),
    b.branch(symbol, (r) => [carried(value, r)], named(strings), key, CARRIER),
  ];
}

/** The evaluated operands reach HasProperty without reading a property or converting a key on a primitive RHS. */
export function dynamicHasProperty(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [receiver, operand] = instr.args as readonly [IrValueId, IrValueId];
  const valid = b.holds(instr, receiver, b.admitted.filter(served));
  const invalid = (r: IrValueId) =>
    typeErrorThen({ ...b, carrier: CARRIER }, "Cannot use 'in' operator on a non-object", booleanConst(false, r));
  const lookup = (r: IrValueId): IrInstr[] => {
    const literal = constantOperandOf(b.definitions, operand);
    const known =
      literal?.kind === "const" && literal.value.kind === "f64"
        ? String(literal.value.value)
        : constantArgumentOf(b.definitions, operand);
    const resolved = known === "valueOf" && holdsFamily(b.program, "object");
    const safeMiss =
      known !== undefined &&
      !isRealmCatalogKey(known) &&
      !(b.program.objects.mayHoldStringObjects && isArrayIndexKey(known));
    const [key, found] = [b.fresh(), b.fresh()];
    const query = [
      ...toPropertyKey(b, instr, operand, key, known),
      realmCall(
        resolved ? "js.object.has-resolved" : "js.object.has",
        [receiver, key],
        resolved || safeMiss ? r : found,
      ),
    ];
    if (resolved || safeMiss) return query;
    return [
      ...query,
      b.branch(
        found,
        (s) => [booleanConst(true, s)],
        (s) => {
          const unread = b.fresh();
          return [
            ...b.abort(instr, "property presence can depend on unpopulated realm properties", unread),
            { kind: "unary", op: "ref.is_null", rand: unread, result: s, resultType: BOOLEAN },
          ];
        },
        r,
        BOOLEAN,
      ),
    ];
  };
  const result = instr.result!;
  if (valid.known !== undefined) return valid.known ? lookup(result) : invalid(result);
  return [...valid.instrs, b.branch(valid.cond, lookup, invalid, result, BOOLEAN)];
}

/**
 * The legalized `Object.<name>(…args)` into the call's result: the static's algorithm, without a read of the static
 * ((#7580) the kernel lets no program change one: `NativeRealmIntrinsic.fixed`).
 */
export const dynamicObjectStatic = (b: ObjectStaticBuilders, instr: Call, name: NativeObjectStatic): IrInstr[] =>
  objectStatic(b, instr, name, instr.args, instr.result!);

/**
 * (#7580) Whether `callee` is the realm's `Object.<name>`, answering its algorithm over `args` (`this` is not
 * read), each argument the call lacks `undefined`: the identity row of a call through a value.
 */
export function objectStaticTest(
  b: ObjectStaticBuilders,
  instr: Call,
  name: NativeObjectStatic,
  callee: IrValueId,
  args: readonly IrValueId[],
): BuiltinMethodTest {
  const missing = Array.from({ length: Math.max(0, nativeObjectStatic(name)!.length - args.length) }, () => b.fresh());
  missing.forEach((value) => b.kinds.learn(value, ["undefined"]));
  return identityTest(b, instr, objectStaticId(name), callee, (r) => [
    ...missing.map((value) => b.intrinsic(instr, "js.value.undefined", [], value)),
    ...objectStatic(b, instr, name, [...args, ...missing], r),
  ]);
}

/** The algorithm of `Object.<name>(…args)` into `result` (`args` as long as the static's `length`). */
function objectStatic(
  b: ObjectStaticBuilders,
  instr: Call,
  name: NativeObjectStatic,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [first, second, third] = args as [IrValueId, IrValueId, IrValueId | undefined];
  const undefinedValue = (r: IrValueId) => b.intrinsic(instr, "js.value.undefined", [], r);
  /** `inside` where `value` holds a kind `test` accepts, else `outside` over the kinds it rejects: one test, once. */
  const splitKinds = (
    value: IrValueId,
    test: (kind: CarrierKind) => boolean,
    inside: Arm,
    outside: (kinds: readonly CarrierKind[]) => Arm,
    r: IrValueId,
  ) => {
    const kinds = b.kinds.kindsOf(value);
    const accepted = kinds.filter(test);
    const rejected = kinds.filter((kind) => !test(kind));
    if (rejected.length === 0) return inside(r);
    if (accepted.length === 0) return outside(rejected)(r);
    const is = b.fresh();
    return [...b.anyKind(instr, accepted, value, is), b.branch(is, inside, outside(rejected), r, CARRIER)];
  };
  /** The kernel uses one operation for objects and functions; emit that arm once. */
  const byKind = (value: IrValueId, object: Arm, other: (kind: CarrierKind, r: IrValueId) => IrInstr[], r: IrValueId) =>
    splitKinds(value, served, object, (others) => (s) => b.kindChain(instr, value, s, other, others, CARRIER), r);
  /** ToPropertyKey of `value`, then `then` with the key's carrier. */
  const withKey = (value: IrValueId, then: (key: IrValueId) => IrInstr[]): IrInstr[] => {
    const key = b.fresh();
    return [...toPropertyKey(b, instr, value, key), ...then(key)];
  };
  const nullish = (kind: CarrierKind) => MEMBER_ACCESS_ARM[kind] === "type-error";
  /** (#7561) `then`, but the run-time abort for a key the realm lacks on `object` (`unlessUnheldOwnKey`). */
  const unlessUnheld = (object: IrValueId, key: IrValueId | undefined, then: Arm) =>
    unlessUnheldOwnKey(b, instr, b.program, object, key && constantArgumentOf(b.definitions, key), then);
  const ownPropertiesOfString = `Object.${name} of a string: needs the String object's own properties`;
  /**
   * ObjectDefineProperties(object, properties) after ToObject(properties), answering `object`. A number or a Boolean
   * becomes a wrapper without own properties; a string's own index properties need the String object the realm lacks.
   * `undefinedMap`: what an `undefined` map is: `Object.defineProperties` throws ToObject's TypeError, `Object.create`
   * takes it as no properties at all.
   */
  const defineAll = (object: IrValueId, properties: IrValueId, r: IrValueId, undefinedMap: "TypeError" | "none") =>
    byKind(
      properties,
      unlessUnheld(properties, undefined, (s) => [
        realmCall("js.object.descriptors-define", [object, properties]),
        carried(object, s),
      ]),
      (kind, s) =>
        undefinedMap === "none" && kind === "undefined"
          ? [carried(object, s)]
          : nullish(kind)
            ? typeErrorAnswer(b, instr, TO_OBJECT, s)
            : kind === "string"
              ? b.abort(instr, ownPropertiesOfString, s)
              : [carried(object, s)],
      r,
    );
  const onObject = (object: Arm) =>
    byKind(first, object, (_kind, r) => typeErrorAnswer(b, instr, `Object.${name} called on non-object`, r), result);
  switch (name) {
    case "defineProperty":
      return onObject((r) =>
        withKey(second, (key) =>
          unlessUnheld(first, second, (s) => [
            realmCall("js.object.descriptor-define", [first, key, third!]),
            carried(first, s),
          ])(r),
        ),
      );
    case "defineProperties":
      return onObject(unlessUnheld(first, undefined, (r) => defineAll(first, second, r, "TypeError")));
    case "getOwnPropertyDescriptor":
      return byKind(
        first,
        (r) =>
          withKey(second, (key) =>
            unlessUnheld(first, second, (s) => [realmCall("js.object.own-descriptor", [first, key], s)])(r),
          ),
        (kind, r) =>
          nullish(kind)
            ? typeErrorAnswer(b, instr, TO_OBJECT, r)
            : withKey(second, () =>
                kind === "string" ? b.abort(instr, ownPropertiesOfString, r) : [undefinedValue(r)],
              ),
        result,
      );
    case "getOwnPropertyNames":
    case "keys": {
      const list: Arm = (r) => [realmCall(OWN_KEY_LIST_STATICS[name], [first], r)];
      // (#7710) Every key a partial intrinsic lacks is a non-enumerable built-in: `keys` needs no intrinsic's guard.
      return byKind(
        first,
        name === "keys"
          ? unlessStringObject(b, instr, b.program, first, undefined, list)
          : unlessUnheld(first, undefined, list),
        (kind, r) => {
          if (nullish(kind)) return typeErrorAnswer(b, instr, TO_OBJECT, r);
          if (kind === "string") return b.abort(instr, ownPropertiesOfString, r);
          const length = b.fresh();
          return [numberConst(0, length), realmCall("js.object.create-array", [length], r)];
        },
        result,
      );
    }
    case "getPrototypeOf":
      // §20.1.2.12: ToObject(O).[[GetPrototypeOf]](); a primitive's wrapper links to the realm's wrapper prototype.
      return byKind(
        first,
        (r) => [realmCall("js.object.get-prototype-of", [first], r)],
        (kind, r) => {
          if (nullish(kind)) return typeErrorAnswer(b, instr, TO_OBJECT, r);
          const prototype = heldPrototype(b.program, kind);
          return prototype
            ? b.realmIntrinsic(prototype, r)
            : b.abort(instr, `Object.getPrototypeOf of ${article(kind)}: the realm lacks its wrapper prototype`, r);
        },
        result,
      );
    case "hasOwn":
      // §20.1.2.13: ToObject(O) throws for `undefined` and `null` before ToPropertyKey(P) converts the key.
      return splitKinds(
        first,
        nullish,
        (r) => typeErrorAnswer(b, instr, TO_OBJECT, r),
        (kinds) => (r) =>
          withKey(second, (key) => {
            const known = constantArgumentOf(b.definitions, second);
            const query = { object: first, key, known, enumerable: false, operation: "Object.hasOwn" };
            return b.kindChain(instr, first, r, ownPropertyOfKind(b, instr, b.program, query), kinds, CARRIER);
          }),
        result,
      );
    case "freeze":
    case "seal":
    case "preventExtensions": {
      // PreventExtensions and SetIntegrityLevel of an ordinary object always succeed; the call answers `first`.
      // ES2015+: a primitive argument is returned as is, never a TypeError.
      const set = (r: IrValueId) =>
        name === "preventExtensions"
          ? [realmCall("js.object.prevent-extensions", [first], r)]
          : b.selectorCall("js.object.set-integrity", [first], Number(name === "freeze"), r);
      return byKind(
        first,
        (r) => [...set(b.fresh()), carried(first, r)],
        (_kind, r) => [carried(first, r)],
        result,
      );
    }
    case "isExtensible":
    case "isFrozen":
    case "isSealed": {
      const predicate = b.fresh();
      const extensible = name === "isExtensible";
      const test = (r: IrValueId) =>
        extensible
          ? [realmCall("js.object.is-extensible", [first], r)]
          : b.selectorCall("js.object.test-integrity", [first], Number(name === "isFrozen"), r);
      return [
        ...b.kindChain(
          instr,
          first,
          predicate,
          (kind, r) => (served(kind) ? test(r) : [booleanConst(!extensible, r)]),
          b.kinds.kindsOf(first),
          BOOLEAN,
        ),
        b.intrinsic(instr, "js.boolean.box", [predicate], result),
      ];
    }
    case "create":
      // The prototype must be an object or null: an ordinary object links (a function is no ordinary object, which the
      // realm's creation takes: the abort), `null` ends the chain.
      return b.kindChain(
        instr,
        first,
        result,
        (kind, r) => {
          const object = b.fresh();
          const create =
            MEMBER_ACCESS_ARM[kind] === "object"
              ? realmCall("js.object.create-with-prototype", [first], object)
              : kind === "null"
                ? realmCall("js.object.create-null", [], object)
                : undefined;
          if (create) return [create, ...defineAll(object, second, r, "none")];
          return served(kind)
            ? b.abort(instr, `Object.create with ${article(kind)} prototype`, r)
            : typeErrorAnswer(b, instr, "Object prototype may only be an Object or null", r);
        },
        b.kinds.kindsOf(first),
        CARRIER,
      );
  }
}
