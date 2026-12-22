// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The walk over a source's own enumerable properties, written once ({@link copyOwnEnumerable}), and the
 * operations that are that walk with a different store: CopyDataProperties (§7.3.26; an object spread and an object
 * rest element, `COPY_DATA_PROPERTIES_HELPER`), which defines each property on its target, `Object.assign`
 * (§20.1.2.1), which sets it, and (#8507) `Object.entries` and `Object.values` (EnumerableOwnProperties, §7.3.23),
 * which append it to a list. Every step is the realm's own operation in the specification's order: ToObject of the
 * source, [[OwnPropertyKeys]] once, then per key [[GetOwnProperty]], [[Get]] and the store. A source the realm cannot
 * list (a proxy, a TypedArray) is that operation's run-time abort.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { OwnKeyListContract } from "../runtime/contracts/manifest.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayOfValues } from "./dynamic-array-constructors.js";
import { appendAt, elementAt, emptyArray, indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { INDEX, forEachArgument, indexLoop, writeSlot } from "./dynamic-index-loop.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import { toObjectOrThrow } from "./dynamic-object-constructors.js";
import { objectStatic, toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { TO_OBJECT, argumentCount, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, isSymbolKind, objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { ownKeyList } from "./own-property-guards.js";
import { positions, stringLength } from "./string-positions.js";

type Call = Extract<IrInstr, { kind: "call" }>;
/** What is done with one copied property: its key and the value [[Get]] answered. */
type Store = (key: IrValueId, value: IrValueId) => IrInstr[];

/**
 * `COPY_DATA_PROPERTIES_HELPER(target, source, ...excluded)`: CopyDataProperties onto the realm object `target`,
 * without the keys `excluded` (the values an object pattern read before its rest element, compared as property keys).
 */
export function dynamicCopyDataProperties(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [target, source, ...excluded] = instr.args as [IrValueId, IrValueId, ...IrValueId[]];
  return copyOwnEnumerable(b, instr, source, { keys: "js.object.own-keys", excluded }, (key, value) => {
    const word = b.fresh();
    return [numberConst(FULL_DATA_DESCRIPTOR, word), realmCall("js.object.define-data", [target, key, value, word])];
  });
}

/**
 * `Object.assign(target, ...sources)` into `result`: ToObject of the target (a TypeError for `undefined` and `null`),
 * then each source's own enumerable properties stored with a throwing [[Set]], so a setter of the target runs and a
 * refused write is a TypeError. The sources are the call's own arguments, or its caller vector's past the first.
 */
export function objectAssign(
  b: ObjectStaticBuilders,
  call: Pick<BuiltinCall, "args" | "argumentVector">,
  instr: Call,
  result: IrValueId,
): IrInstr[] {
  const { args, argumentVector } = call;
  const to = b.fresh();
  b.kinds.learn(to, objectKinds(b.admitted));
  const assign = (source: IrValueId): IrInstr[] =>
    copyOwnEnumerable(b, instr, source, { keys: "js.object.own-keys" }, (key, value) =>
      computedMemberAccess(
        b.memberAccess,
        { instr, recv: to, key, mode: { kind: "write", value, failure: "throw" } },
        b.fresh(),
      ),
    );
  const [one, count] = [b.fresh(), b.fresh()];
  return [
    ...toObjectOrThrow(b, instr, args[0]!, to),
    ...(argumentVector === undefined
      ? args.slice(1).flatMap(assign)
      : [
          numberConst(1, one),
          argumentCount(argumentVector, count),
          ...forEachArgument(b, "Object.assign source", argumentVector, one, count, assign),
        ]),
    carried(to, result),
  ];
}

/**
 * (#8507) `Object.entries(value)` or `Object.values(value)` into `result`: a TypeError for `undefined` and `null`,
 * else the list of its own enumerable string-keyed properties, each a value or a new array of key and value.
 */
export function objectPropertyList(
  b: ObjectStaticBuilders,
  instr: Call,
  name: "entries" | "values",
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const list =
    (walk: (store: Store) => IrInstr[]): Arm =>
    (r) => {
      const zero = b.fresh();
      const next = b.slot(`Object.${name} index`, INDEX);
      const append: Store = (key, property) => {
        if (name === "values") return appendAt(b, next, r, property);
        const entry = b.fresh();
        return [...arrayOfValues(b, [key, property], entry), ...appendAt(b, next, r, entry)];
      };
      return [...emptyArray(b, r), numberConst(0, zero), writeSlot(next, zero), ...walk(append)];
    };
  return b.splitKinds(
    instr,
    value,
    (kind) => kind === "undefined" || kind === "null",
    (r) => typeErrorAnswer(b, instr, TO_OBJECT, r),
    (held) => list((store) => copyOwnEnumerable(b, instr, value, { keys: "js.object.own-names", held }, store)),
    result,
    CARRIER,
  );
}

/** The own enumerable properties of a string's wrapper (§10.4.3), read off the string `value`: its code units. */
function forEachCodeUnit(b: ObjectStaticBuilders, instr: Call, value: IrValueId, store: Store): IrInstr[] {
  const [text, subject, zero, length] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const visit = (index: IrValueId): IrInstr[] => {
    const [key, unit] = [b.fresh(), b.fresh()];
    const bounds: IrInstr[] = [];
    const p = positions(b.fresh, bounds);
    const at = p.integer(index);
    const end = p.add(at, p.constant(1));
    return [
      ...bounds,
      realmCall("js.object.string-substring", [subject, at, end], unit),
      ...indexKey(b, index, key),
      ...store(key, unit),
    ];
  };
  return [
    b.intrinsic(instr, "js.value.as_string", [value], text),
    carried(text, subject),
    stringLength(text, length),
    numberConst(0, zero),
    ...indexLoop(b, "code unit", zero, length, visit),
  ];
}

/** What a walk reads: the list of keys, those it leaves out, and the kinds its source may be. */
interface Walk {
  readonly keys: OwnKeyListContract;
  readonly excluded?: readonly IrValueId[];
  readonly held?: readonly CarrierKind[];
}

/**
 * The walk: `source`'s own `keys` once, in order, and `store` for each enumerable one that is none of `excluded`. A
 * string needs no String object: its enumerable own properties are its code units.
 */
function copyOwnEnumerable(
  b: ObjectStaticBuilders,
  instr: Call,
  source: IrValueId,
  { keys: contract, excluded = [], held = b.kinds.kindsOf(source) }: Walk,
  store: Store,
): IrInstr[] {
  const [isString, from, keys, length, zero] = Array.from({ length: 5 }, b.fresh);
  const filter = keyFilter(b, instr, excluded);
  const others = held.filter((kind) => kind !== "string");
  b.kinds.learn(keys, ["object"]);
  const visit = (index: IrValueId): IrInstr[] => {
    const key = b.fresh();
    b.kinds.learn(key, propertyKeyKinds(b));
    return [
      ...elementAt(b, keys, index, key),
      ...filter.unlessExcluded(key, storeIfEnumerable(b, instr, from, key, store)),
    ];
  };
  const ofObject = (): IrInstr[] => [
    ...copySource(b, instr, source, others, from),
    ...copySourceKeys(b, instr, from, contract, keys),
    ...lengthOfArrayLike(b, instr, keys, length).instrs,
    numberConst(0, zero),
    ...indexLoop(b, "copied key", zero, length, visit),
  ];
  const ofString = (): IrInstr[] =>
    forEachCodeUnit(b, instr, source, (key, unit) => filter.unlessExcluded(key, store(key, unit)));
  if (others.length === held.length) return [...filter.instrs, ...ofObject()];
  if (others.length === 0) return [...filter.instrs, ...ofString()];
  return [
    ...filter.instrs,
    ...b.kindTest(instr, "string", source, isString),
    statementIf(isString, ofString(), ofObject()),
  ];
}

/** The kinds of a property key. */
const propertyKeyKinds = (b: ObjectStaticBuilders): readonly CarrierKind[] =>
  b.admitted.filter((kind) => kind === "string" || isSymbolKind(kind));

/** The property keys of `excluded`, converted once, and a step that runs only for a key that is none of them. */
function keyFilter(b: ObjectStaticBuilders, instr: Call, excluded: readonly IrValueId[]) {
  const names = excluded.map(() => b.fresh());
  names.forEach((name) => b.kinds.learn(name, propertyKeyKinds(b)));
  const isExcluded = (key: IrValueId): Arm =>
    names.reduce<Arm>(
      (rest, name) => (r) => {
        const same = b.fresh();
        return [
          b.intrinsic(instr, "js.value.strict_eq", [key, name], same),
          b.branch(same, (s) => [booleanConst(true, s)], rest, r, BOOLEAN),
        ];
      },
      (r) => [booleanConst(false, r)],
    );
  return {
    instrs: excluded.flatMap((value, position) => toPropertyKey(b, instr, value, names[position]!)),
    unlessExcluded: (key: IrValueId, step: IrInstr[]): IrInstr[] => {
      const skipped = b.fresh();
      return names.length === 0 ? step : [...isExcluded(key)(skipped), statementIf(skipped, [], step)];
    },
  };
}

/** Steps 4.c.i-ii of one key: its own descriptor, then its value and `store` where that descriptor is enumerable. */
function storeIfEnumerable(
  b: ObjectStaticBuilders,
  instr: Call,
  from: IrValueId,
  key: IrValueId,
  store: Store,
): IrInstr[] {
  const [descriptor, absent, name, text, flag, enumerable, value] = Array.from({ length: 7 }, b.fresh);
  b.kinds.learn(descriptor, ["undefined", "object"]);
  return [
    ...objectStatic(b, instr, "getOwnPropertyDescriptor", [from, key], descriptor),
    // A key a proxy lists without owning it, or one a getter deleted, has no descriptor.
    ...b.kindTest(instr, "undefined", descriptor, absent),
    statementIf(
      absent,
      [],
      [
        b.text("enumerable", text),
        carried(text, name),
        realmCall("js.object.get", [descriptor, name, descriptor], flag),
        b.intrinsic(instr, "js.value.to_boolean", [flag], enumerable),
        statementIf(enumerable, [
          ...computedMemberAccess(b.memberAccess, { instr, recv: from, key, mode: { kind: "read" } }, value),
          ...store(key, value),
        ]),
      ],
    ),
  ];
}

/**
 * The object the walk reads into `from`: `source`, one of `held`, where it is an object, else `undefined`, as there is
 * nothing to copy: `undefined` and `null` (§7.3.26 step 3), and a number, a Boolean, a Symbol or a BigInt, whose
 * wrapper owns no property.
 */
function copySource(
  b: ObjectStaticBuilders,
  instr: Call,
  source: IrValueId,
  held: readonly CarrierKind[],
  from: IrValueId,
): IrInstr[] {
  b.kinds.learn(
    from,
    b.admitted.filter((kind) => IS_OBJECT[kind] || kind === "undefined"),
  );
  return b.splitKinds(
    instr,
    source,
    (kind) => IS_OBJECT[kind],
    (r) => [carried(source, r)],
    () => (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
    from,
    CARRIER,
    held,
  );
}

/** The own-key list `contract` of what {@link copySource} answered, as a realm array into `keys`: none for `undefined`. */
function copySourceKeys(
  b: ObjectStaticBuilders,
  instr: Call,
  from: IrValueId,
  contract: OwnKeyListContract,
  keys: IrValueId,
): IrInstr[] {
  const object = b.fresh();
  b.kinds.learn(object, objectKinds(b.kinds.kindsOf(from)));
  return b.splitKinds(
    instr,
    from,
    (kind) => IS_OBJECT[kind],
    (r) => [carried(from, object), ...ownKeyList(b, instr, b.program, object, contract)(r)],
    () => (r) => emptyArray(b, r),
    keys,
    CARRIER,
  );
}
