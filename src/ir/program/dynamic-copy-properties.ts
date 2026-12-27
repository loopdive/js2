// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The walk over a source's own enumerable properties, written once ({@link copyOwnEnumerable}), and the
 * operations that are that walk with a different store: CopyDataProperties (§7.3.26; an object spread and an object
 * rest element, `COPY_DATA_PROPERTIES_HELPER`), which defines each property on its target, `Object.assign`
 * (§20.1.2.1), which sets it, (#8507) `Object.entries` and `Object.values` (EnumerableOwnProperties, §7.3.23), which
 * append it to a list, and (#8586) a keyed Promise combinator, which takes it as an element. Every step is the realm's
 * own operation in the specification's order: ToObject of the source, [[OwnPropertyKeys]] once, then per key
 * [[GetOwnProperty]], [[Get]] and the store, a proxy's by its traps. A source the realm cannot list (a TypedArray) is
 * that operation's run-time abort.
 */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { OwnKeyListContract } from "../runtime/contracts/manifest.js";
import { ownsProperty, type BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayOfValues } from "./dynamic-array-constructors.js";
import { appendAt, createDataProperty, emptyArray, unlessAnsweredByRealm } from "./dynamic-array-like.js";
import { indexKey } from "./dynamic-index-operations.js";
import { INDEX, forEachArgument, indexLoop, writeSlot } from "./dynamic-index-loop.js";
import type { ValueStep } from "./dynamic-iterator-protocol.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import { toObjectOrThrow } from "./dynamic-object-constructors.js";
import { ownPropertyKeys, toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { TO_OBJECT, argumentCount, realmCall, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, objectKinds, propertyKeyKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, nullConst, numberConst, statementIf } from "./dynamic-value-types.js";
import { forEachKey } from "./own-key-loop.js";
import { positions, stringLength } from "./string-positions.js";

type Call = Extract<IrInstr, { kind: "call" }>;
/** What is done with one copied property: its key and the value [[Get]] answered. */
type Store = (key: IrValueId, value: IrValueId) => IrInstr[];

/**
 * `COPY_DATA_PROPERTIES_HELPER(target, source, ...excluded)`: CopyDataProperties onto the realm object `target`,
 * without the keys `excluded` (the values an object pattern read before its rest element, compared as property keys).
 * (#10000) The realm copies them at once where it can.
 */
export function dynamicCopyDataProperties(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [target, source, ...excluded] = instr.args as [IrValueId, IrValueId, ...IrValueId[]];
  const filter = keyFilter(b, instr, excluded);
  const steps = copyOwnEnumerable(b, instr, source, { keys: "js.object.own-keys", filter }, (key, value) =>
    createDataProperty(b, target, key, value),
  );
  const names = b.fresh();
  return [
    ...filter.instrs,
    ...unlessDoneByRealm(b, "js.object.try-copy-own", [source, target, names], steps, () =>
      excluded.length === 0 ? [nullConst(names)] : vectorOf(b, filter.names, names),
    ),
  ];
}

/**
 * `steps`, unless the realm did the same at once: it answers false before it does anything these steps would not do
 * again. `prepare` makes what `attempt` alone needs.
 */
function unlessDoneByRealm(
  b: ObjectStaticBuilders,
  attempt: "js.object.try-copy-own" | "js.object.try-assign-own",
  args: IrValueId[],
  steps: IrInstr[],
  prepare: () => IrInstr[] = () => [],
): IrInstr[] {
  if (forcesMiss()) return steps;
  const done = b.fresh();
  return [...prepare(), realmCall(attempt, args, done), statementIf(done, [], steps)];
}

/**
 * `Object.assign(target, ...sources)` into `result`: ToObject of the target (a TypeError for `undefined` and `null`),
 * then each source's own enumerable properties stored with a throwing [[Set]], so a setter of the target runs and a
 * refused write is a TypeError. The sources are the call's own arguments, or its caller vector's past the first.
 */
export function objectAssign(
  b: ObjectStaticBuilders,
  call: Pick<BuiltinCall, "args" | "argumentVector">,
  instr: IrInstr,
  result: IrValueId,
): IrInstr[] {
  const { args, argumentVector } = call;
  const to = b.fresh();
  b.kinds.learn(to, objectKinds(b.admitted));
  const assign = (source: IrValueId): IrInstr[] =>
    unlessDoneByRealm(
      b,
      "js.object.try-assign-own",
      [source, to],
      copyOwnEnumerable(b, instr, source, { keys: "js.object.own-keys" }, (key, value) =>
        computedMemberAccess(
          b.memberAccess,
          { instr, recv: to, key, mode: { kind: "write", value, failure: "throw" } },
          b.fresh(),
        ),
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
  instr: IrInstr,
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
  return b.answeringProxies.splitKinds(
    instr,
    value,
    (kind) => kind === "undefined" || kind === "null",
    (r) => typeErrorAnswer(b, instr, TO_OBJECT, r),
    (held) => {
      const listed = list((store) => copyOwnEnumerable(b, instr, value, { keys: "js.object.own-names", held }, store));
      return unlessAnsweredByRealm(b, `js.object.try-own-${name}`, value, listed);
    },
    result,
    CARRIER,
  );
}

/**
 * (#8586) `step` with the value and the key of each own enumerable property of `source`, Symbols included, for `what`,
 * whose TypeError a `source` that is no object is.
 */
export function forEachEnumerableOwn(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  source: IrValueId,
  what: string,
  step: ValueStep,
): IrInstr[] {
  const held = objectKinds(b.kinds.kindsOf(source));
  return b.answeringProxies.splitKinds(
    instr,
    source,
    (kind) => IS_OBJECT[kind],
    (r) => [
      ...copyOwnEnumerable(b, instr, source, { keys: "js.object.own-keys", held }, (key, value) => step(value, key)),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ],
    () => (r) => typeErrorAnswer(b, instr, `${what} called on non-object`, r),
    b.fresh(),
    CARRIER,
  );
}

/** The own enumerable properties of a string's wrapper (§10.4.3), read off the string `value`: its code units. */
function forEachCodeUnit(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, store: Store): IrInstr[] {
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

/** What a walk reads: the list of keys, a filter of those it leaves out, and the kinds its source may be. */
interface Walk {
  readonly keys: OwnKeyListContract;
  readonly filter?: Pick<ReturnType<typeof keyFilter>, "unlessExcluded">;
  readonly held?: readonly CarrierKind[];
}

/**
 * The walk: `source`'s own `keys` once, in order, and `store` for each enumerable one that `filter` lets through. A
 * string needs no String object: its enumerable own properties are its code units.
 */
function copyOwnEnumerable(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  source: IrValueId,
  { keys: contract, filter = keyFilter(b, instr, []), held = b.kinds.kindsOf(source) }: Walk,
  store: Store,
): IrInstr[] {
  const [isString, from] = [b.fresh(), b.fresh()];
  const others = held.filter((kind) => kind !== "string");
  const visit = (key: IrValueId): IrInstr[] => {
    b.kinds.learn(key, propertyKeyKinds(b.admitted));
    return filter.unlessExcluded(key, storeIfEnumerable(b, instr, from, key, store));
  };
  const ofObject = (): IrInstr[] => [
    ...copySource(b, instr, source, others, from),
    ...forEachKey(b, instr, "copied key", copySourceKeys(b, instr, from, contract), visit),
  ];
  const ofString = (): IrInstr[] =>
    forEachCodeUnit(b, instr, source, (key, unit) => filter.unlessExcluded(key, store(key, unit)));
  if (others.length === held.length) return ofObject();
  if (others.length === 0) return ofString();
  return [...b.kindTest(instr, "string", source, isString), statementIf(isString, ofString(), ofObject())];
}

/** The property keys of `excluded`, converted once into `names` by `instrs`, and a step that runs only for a key that is none of them. */
function keyFilter(b: ObjectStaticBuilders, instr: IrInstr, excluded: readonly IrValueId[]) {
  const names = excluded.map(() => b.fresh());
  names.forEach((name) => b.kinds.learn(name, propertyKeyKinds(b.admitted)));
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
    names,
    instrs: excluded.flatMap((value, position) => toPropertyKey(b, instr, value, names[position]!)),
    unlessExcluded: (key: IrValueId, step: IrInstr[]): IrInstr[] => {
      const skipped = b.fresh();
      return names.length === 0 ? step : [...isExcluded(key)(skipped), statementIf(skipped, [], step)];
    },
  };
}

/**
 * Steps 4.c.i-ii of one key: its value and `store` where it is an own enumerable property. A key a proxy lists without
 * owning it, or one a getter deleted, is none.
 */
function storeIfEnumerable(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  from: IrValueId,
  key: IrValueId,
  store: Store,
): IrInstr[] {
  const [owned, enumerable, value] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...ownsProperty(b, instr, { object: from, key, known: undefined, enumerable: true })(owned),
    b.intrinsic(instr, "js.value.to_boolean", [owned], enumerable),
    statementIf(enumerable, [
      ...computedMemberAccess(b.memberAccess, { instr, recv: from, key, mode: { kind: "read" } }, value),
      ...store(key, value),
    ]),
  ];
}

/**
 * The object the walk reads into `from`: `source`, one of `held`, where it is an object, else `undefined`, as there is
 * nothing to copy: `undefined` and `null` (§7.3.26 step 3), and a number, a Boolean, a Symbol or a BigInt, whose
 * wrapper owns no property.
 */
function copySource(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  source: IrValueId,
  held: readonly CarrierKind[],
  from: IrValueId,
): IrInstr[] {
  b.kinds.learn(
    from,
    b.admitted.filter((kind) => IS_OBJECT[kind] || kind === "undefined"),
  );
  return b.answeringProxies.splitKinds(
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

/** The own-key list `contract` of what {@link copySource} answered, as a realm array: none for `undefined`. */
function copySourceKeys(b: ObjectStaticBuilders, instr: IrInstr, from: IrValueId, contract: OwnKeyListContract): Arm {
  const object = b.fresh();
  b.kinds.learn(object, objectKinds(b.kinds.kindsOf(from)));
  return (keys) =>
    b.answeringProxies.splitKinds(
      instr,
      from,
      (kind) => IS_OBJECT[kind],
      (r) => [carried(from, object), ...ownPropertyKeys(b, instr, object, contract)(r)],
      () => (r) => emptyArray(b, r),
      keys,
      CARRIER,
    );
}
