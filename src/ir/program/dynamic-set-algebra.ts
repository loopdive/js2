// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8407) The Set methods that take another set (§24.2.4) in the dynamic-value legalization. The other set is any
 * object with a `size`, a `has` and `keys` ({@link setRecord}). A method walks the receiver's entries and asks the
 * other's `has`, or walks the other's `keys()` and asks the receiver ({@link Walks}); most choose by the sizes. Its
 * answer is a new Set, or a Boolean that one key decides ({@link decides}).
 */
import {
  COLLECTION_ENTRY,
  KEYED_COLLECTIONS,
  collectionSizeGetterId,
  type SetAlgebraMethod,
} from "../../shared/contracts/keyed-collections.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { entryOf, forEachEntry } from "./dynamic-collection-entries.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { forEachIteratorValue, iteratorFromMethod, recordOf, requireObject } from "./dynamic-iterator-protocol.js";
import { truncatedNumber } from "./dynamic-number-steps.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, operand, rangeError, realmCall, typeError } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

/** What a method does with each key it walks. */
type Visit = (key: IrValueId) => IrInstr[];
/** A walk over keys; `stop`: a Boolean `visit` defines, which ends the walk. `before` runs once the walk's iterator is made. */
type Walk = (visit: Visit, options?: { readonly stop?: IrValueId; readonly before?: IrInstr[] }) => IrInstr[];

/** A method's call: its receiver and the set record of its argument. */
interface Walks {
  readonly b: ObjectStaticBuilders;
  readonly instr: IrInstr;
  /** The keys of a Set, live. */
  readonly keysOf: (set: IrValueId) => Walk;
  /** The receiver's keys, and the other set's. */
  readonly ownKeys: Walk;
  readonly otherKeys: Walk;
  /** Whether the other set, asked by its `has`, or the receiver has `key`. */
  readonly inOther: (key: IrValueId, result: IrValueId) => IrInstr[];
  readonly inOwn: (key: IrValueId, result: IrValueId) => IrInstr[];
  /** `then` where the size of `which` set is at most the one of the other, else `otherwise`. */
  readonly whereAtMost: (which: "own" | "other", then: IrInstr[], otherwise: IrInstr[]) => IrInstr[];
}
type Algebra = (walks: Walks) => Arm;

const SET_SELECTOR = KEYED_COLLECTIONS.findIndex(({ name }) => name === "Set");

/** GetSetRecord (§24.2.1.2) of `value`: `size` as an integer or infinity, then the methods `has` and `keys`. */
function setRecord(b: ObjectStaticBuilders, instr: IrInstr, what: string, value: IrValueId) {
  const [object, rawSize, size, ordered, zero, valid] = Array.from({ length: 6 }, b.fresh);
  const readSize = getNamedOf(b, object, "size", rawSize);
  const method = (name: "has" | "keys") => {
    const found = b.fresh();
    const read = getNamedOf(b, object, name, found);
    const callable = b.callable(instr, found);
    const refusal = typeError({ ...b, carrier: CARRIER }, `${what}: '${name}' of the other set is not a function`);
    return { found, instrs: [...read.instrs, read.get, ...callable.instrs, statementIf(callable.cond, [], refusal)] };
  };
  const [has, keys] = [method("has"), method("keys")];
  return {
    object,
    size,
    has: has.found,
    keys: keys.found,
    instrs: [
      ...requireObject(b, instr, value, `${what}: the other set is not an object`, object),
      ...readSize.instrs,
      readSize.get,
      ...truncatedNumber(b, instr, rawSize, size),
      booleanOf("f64.eq", size, size, ordered),
      statementIf(ordered, [], typeError({ ...b, carrier: CARRIER }, `${what}: 'size' of the other set is NaN`)),
      numberConst(0, zero),
      booleanOf("f64.le", zero, size, valid),
      statementIf(valid, [], rangeError({ ...b, carrier: CARRIER }, `${what}: 'size' of the other set is negative`)),
      ...has.instrs,
      ...keys.instrs,
    ],
  };
}

const append = (b: ObjectStaticBuilders, instr: IrInstr, set: IrValueId, value: IrValueId): IrInstr[] => {
  const entry = entryOf(b, instr, set, value);
  return [...entry.instrs, realmCall("js.object.collection-put", [set, entry.index, entry.key, entry.key])];
};
const removeFrom = (b: ObjectStaticBuilders, instr: IrInstr, set: IrValueId, value: IrValueId): IrInstr[] => {
  const entry = entryOf(b, instr, set, value);
  return [...entry.instrs, statementIf(entry.present, [realmCall("js.object.collection-remove", [set, entry.index])])];
};

/** `then` or `otherwise` by the Boolean `test` answers. */
const where = ({ b }: Walks, test: (result: IrValueId) => IrInstr[], then: IrInstr[], otherwise: IrInstr[] = []) => {
  const holds = b.fresh();
  return [...test(holds), statementIf(holds, then, otherwise)];
};

const newSet = (b: ObjectStaticBuilders, result: IrValueId): IrInstr[] =>
  b.selectorCall("js.object.create-collection", [], SET_SELECTOR, result);
/** A new Set of the receiver's keys. */
const copy = ({ b, instr, ownKeys }: Walks, result: IrValueId): IrInstr[] => [
  ...newSet(b, result),
  ...ownKeys((key) => append(b, instr, result, key)),
];

const union: Algebra = (walks) => (r) =>
  walks.otherKeys((key) => append(walks.b, walks.instr, r, key), { before: copy(walks, r) });

const intersection: Algebra = (walks) => (r) => {
  const { b, instr, ownKeys, otherKeys, inOther, inOwn, whereAtMost } = walks;
  const common =
    (test: Walks["inOwn"]): Visit =>
    (key) =>
      where(walks, (held) => test(key, held), append(b, instr, r, key));
  return [...newSet(b, r), ...whereAtMost("own", ownKeys(common(inOther)), otherKeys(common(inOwn)))];
};

/** §24.2.4.5 walks its copy of the receiver's entries, the answer: `has` may change the receiver, but not the copy. */
const difference: Algebra = (walks) => (r) => {
  const { b, instr, keysOf, otherKeys, inOther, whereAtMost } = walks;
  const drop: Visit = (key) => removeFrom(b, instr, r, key);
  return [
    ...copy(walks, r),
    ...whereAtMost(
      "own",
      keysOf(r)((key) => where(walks, (held) => inOther(key, held), drop(key))),
      otherKeys(drop),
    ),
  ];
};

const symmetricDifference: Algebra = (walks) => (r) => {
  const { b, instr, otherKeys, inOwn } = walks;
  const toggle: Visit = (key) =>
    where(walks, (held) => inOwn(key, held), removeFrom(b, instr, r, key), append(b, instr, r, key));
  return otherKeys(toggle, { before: copy(walks, r) });
};

/** The walk of a Boolean method: a key for which `test` is `on` ends it and is the answer `false`. */
type Search = (walk: Walk, test: Walks["inOwn"], on: boolean) => IrInstr[];
/** A Boolean method: `true`, unless `body` runs `refuse` or a {@link Search} ends early. */
const decides =
  (body: (walks: Walks, search: Search, refuse: () => IrInstr[]) => IrInstr[]): Algebra =>
  (walks) =>
  (r) => {
    const { b, instr } = walks;
    const answer = b.slot("Set method answer", { kind: "i32" });
    const [initial, final] = [b.fresh(), b.fresh()];
    const refuse = () => {
      const no = b.fresh();
      return [booleanConst(false, no), writeSlot(answer, no)];
    };
    const search: Search = (walk, test, on) => {
      const [held, missing] = [b.fresh(), b.fresh()];
      const stop = on ? held : missing;
      const negated: IrInstr = { kind: "unary", op: "i32.eqz", rand: held, result: missing, resultType: BOOLEAN };
      return walk((key) => [...test(key, held), ...(on ? [] : [negated]), statementIf(stop, refuse())], { stop });
    };
    return [
      booleanConst(true, initial),
      writeSlot(answer, initial),
      ...body(walks, search, refuse),
      readSlot(answer, final, BOOLEAN),
      b.intrinsic(instr, "js.boolean.box", [final], r),
    ];
  };

const ALGEBRA: Readonly<Record<SetAlgebraMethod, Algebra>> = {
  difference,
  intersection,
  isDisjointFrom: decides(({ whereAtMost, ownKeys, otherKeys, inOther, inOwn }, search) =>
    whereAtMost("own", search(ownKeys, inOther, true), search(otherKeys, inOwn, true)),
  ),
  isSubsetOf: decides(({ whereAtMost, ownKeys, inOther }, search, refuse) =>
    whereAtMost("own", search(ownKeys, inOther, false), refuse()),
  ),
  isSupersetOf: decides(({ whereAtMost, otherKeys, inOwn }, search, refuse) =>
    whereAtMost("other", search(otherKeys, inOwn, false), refuse()),
  ),
  symmetricDifference,
  union,
};

/** The method `name` on the Set `receiver` with the call's first argument, into `result`. */
export function setAlgebraMethod(
  b: ObjectStaticBuilders,
  name: SetAlgebraMethod,
  { instr, receiver, args }: { instr: IrInstr; receiver: IrValueId; args: readonly (IrValueId | undefined)[] },
  result: IrValueId,
): IrInstr[] {
  const what = `Set.prototype.${name}`;
  const argument = operand(b, instr, args[0]);
  const other = setRecord(b, instr, what, argument.value);
  const keysOf: Walks["keysOf"] =
    (set) =>
    (visit, { stop } = {}) =>
      forEachEntry(
        b,
        what,
        set,
        (index) => {
          const key = b.fresh();
          return [
            ...b.selectorCall("js.object.collection-entry", [set, index], COLLECTION_ENTRY.key, key),
            ...visit(key),
          ];
        },
        stop,
      );
  const otherKeys: Walk = (visit, { stop, before = [] } = {}) => {
    const { record, instrs } = recordOf(b, (r) => iteratorFromMethod(b, instr, what, other.object, other.keys, r));
    return [...instrs, ...before, ...forEachIteratorValue(b, instr, what, record, visit, stop)];
  };
  const walks: Walks = {
    b,
    instr,
    keysOf,
    ownKeys: keysOf(receiver),
    otherKeys,
    inOther: (key, r) => {
      const answer = b.fresh();
      return [
        ...callbackCall(b, instr, what, other.has, other.object, [key], answer),
        b.intrinsic(instr, "js.value.to_boolean", [answer], r),
      ];
    },
    inOwn: (key, r) => entryOf(b, instr, receiver, key, r).instrs,
    whereAtMost: (which, then, otherwise) => {
      const [getter, boxed, size, holds] = Array.from({ length: 4 }, b.fresh);
      const [least, most] = which === "own" ? [size, other.size] : [other.size, size];
      return [
        ...b.realmIntrinsic(collectionSizeGetterId("Set"), getter),
        realmCall("js.object.call-getter", [getter, receiver], boxed),
        ...b.toNumber(instr, boxed, size),
        booleanOf("f64.le", least, most, holds),
        statementIf(holds, then, otherwise),
      ];
    },
  };
  return [...argument.instrs, ...other.instrs, ...ALGEBRA[name](walks)(result)];
}
