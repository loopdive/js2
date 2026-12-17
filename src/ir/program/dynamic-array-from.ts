// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8083) Array's constructor-generic statics, beside the Array constructor (`dynamic-array-constructors.ts`):
 * Array.from (§23.1.2.1) and Array.of (§23.1.2.3). The `this` C makes their result: %Array% itself and any value that
 * is no constructor make an Array (ArrayCreate), any other constructor is constructed (`constructOr`). Each element is
 * CreateDataPropertyOrThrow (the realm's define throws its TypeError), then `length` is Set.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { ITERATOR_PROTOTYPE_ID, OBJECT_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { indexKey, lengthOfArrayLike, setLength } from "./dynamic-array-like.js";
import { ARRAY_ID } from "./dynamic-array-species.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { iteratorMethodOf, type IteratedLength } from "./dynamic-for-of.js";
import { constructOr } from "./dynamic-function-operations.js";
import { callArguments, indexLoop, readSlot, slotLoop, successor } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { attempt, callbackCall, namedKey, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { article, holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const FROM = "Array.from";
const LENGTH = "length";

/**
 * The result of a call of Array.from or Array.of on `this` C: Construct(C, `args`) where C is a constructor other than
 * %Array%, else ArrayCreate(`length`). A constructed Proxy is the run-time abort: the realm's define of an element
 * does not call its `defineProperty` trap.
 */
function created(b: ObjectStaticBuilders, call: BuiltinCall, args: readonly IrValueId[], length: IrValueId): Arm {
  const { instr, receiver } = call;
  const array: Arm = (r) => [realmCall("js.object.create-array", [length], r)];
  const result = builtinMethodChain(
    b,
    [() => identityTest(b, instr, ARRAY_ID, receiver, array)],
    constructOr(b.functionOperations, instr, receiver, args, array),
    CARRIER,
  );
  if (b.memberAccess.proxies === undefined) return result;
  return (r) => {
    const object = b.fresh();
    const proxy: Arm = (s) => b.abort(instr, "Array.from or Array.of constructing a Proxy", s);
    return [
      ...result(object),
      ...b.answeringProxies.splitKinds(
        instr,
        object,
        (kind) => kind === "proxy",
        proxy,
        () => (s) => [carried(object, s)],
        r,
        CARRIER,
      ),
    ];
  };
}

/** `array`'s element `index` defined as `value`, under the key `key` (ToString(`index`)). */
const defineAt = (array: IrValueId, key: IrValueId, value: IrValueId, descriptor: IrValueId): IrInstr =>
  realmCall("js.object.define-data", [array, key, value, descriptor]);

/** The value a `from` takes for the value `value` at `index`: `mapfn`'s answer, else `value` itself. */
export type Mapping = (value: IrValueId, index: IrValueId, result: IrValueId) => IrInstr[];

/** What Array.from reads its elements from, and how it maps each. */
interface Source {
  readonly items: IrValueId;
  readonly map: Mapping;
}

/**
 * Get(`items`, ToString(`index`)), mapped, defined at `index` on `array`; `abrupt` wraps the mapping and the define, the
 * steps whose throw an iterated source closes its iterator on.
 */
function defineMapped(
  b: ObjectStaticBuilders,
  { items, map }: Source,
  array: IrValueId,
  descriptor: IrValueId,
  index: IrValueId,
  abrupt: (steps: IrInstr[]) => IrInstr[],
): IrInstr[] {
  const [key, value, mapped] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...indexKey(b, index, key),
    realmCall("js.object.get", [items, key, items], value),
    ...abrupt([...map(value, index, mapped), defineAt(array, key, mapped, descriptor)]),
  ];
}

/**
 * IteratorClose (§7.4.11) of the default array iterator when `steps` throw (§23.1.2.1 IfAbruptCloseIterator): no
 * program reaches %ArrayIteratorPrototype% (the realm omits every route to it), so a `return` the iterator inherits is
 * one on %IteratorPrototype%'s chain, Object.prototype's alone where the program holds no generator. Its call needs
 * the iterator object, which this lowering never builds: a `return` there is the run-time abort, else the error is
 * rethrown.
 */
function closingIterator(b: ObjectStaticBuilders, instr: IrInstr, steps: IrInstr[]): IrInstr {
  return attempt(b, `${FROM} step error`, steps, (error) => {
    const [prototype, inherited] = [b.fresh(), b.fresh()];
    const key = namedKey(b, "return");
    const id = holdsFamily(b.program, "generator") ? ITERATOR_PROTOTYPE_ID : OBJECT_PROTOTYPE_ID;
    return [
      ...b.realmIntrinsic(id, prototype),
      ...key.instrs,
      realmCall("js.object.has", [prototype, key.key], inherited),
      statementIf(
        inherited,
        b.abort(instr, `${FROM} closing an iterator whose \`return\` the program defined`, b.fresh()),
      ),
      { kind: "throw", value: error, result: null, resultType: null },
    ];
  });
}

/**
 * §23.1.2.1 step 5 over a default array iterator: the result constructed without arguments, then an element per step
 * while the index is below the length `length` reads on that step; `length` is Set to the count.
 */
const fromIterated =
  (b: ObjectStaticBuilders, call: BuiltinCall, source: Source) =>
  (length: IteratedLength): Arm =>
  (r) => {
    const [zero, array, descriptor, count] = Array.from({ length: 4 }, b.fresh);
    const slot = b.slot(`${FROM} index`, { kind: "f64" });
    const lengthKey = namedKey(b, LENGTH);
    const below = (index: IrValueId, inside: IrValueId): IrInstr[] => {
      const end = b.fresh();
      return [
        ...length(source.items, end),
        { kind: "binary", op: "f64.lt", lhs: index, rhs: end, result: inside, resultType: BOOLEAN },
      ];
    };
    return [
      numberConst(0, zero),
      ...created(b, call, [], zero)(array),
      numberConst(FULL_DATA_DESCRIPTOR, descriptor),
      ...slotLoop(b, slot, zero, below, (index, next) => [
        ...defineMapped(b, source, array, descriptor, index, (steps) => [closingIterator(b, call.instr, steps)]),
        ...successor(b, index, next),
      ]),
      readSlot(slot, count),
      ...lengthKey.instrs,
      ...setLength(b, call.instr, FROM, array, lengthKey.key, count),
      carried(array, r),
    ];
  };

/** §23.1.2.1 steps 7-13: LengthOfArrayLike once, the result constructed with it, an element per index, `length` Set. */
const fromArrayLike =
  (b: ObjectStaticBuilders, call: BuiltinCall, source: Source): Arm =>
  (r) => {
    const [length, boxed, zero, array, descriptor] = Array.from({ length: 5 }, b.fresh);
    const read = lengthOfArrayLike(b, call.instr, source.items, length);
    return [
      ...read.instrs,
      b.intrinsic(call.instr, "js.number.box", [length], boxed),
      ...created(b, call, [boxed], length)(array),
      numberConst(FULL_DATA_DESCRIPTOR, descriptor),
      numberConst(0, zero),
      ...indexLoop(b, `${FROM} index`, zero, length, (index) =>
        defineMapped(b, source, array, descriptor, index, (steps) => steps),
      ),
      ...setLength(b, call.instr, FROM, array, read.key, length),
      carried(array, r),
    ];
  };

/**
 * GetMethod(`items`, @@iterator) by the kind of `items` (§23.1.2.1 steps 4-5, (#8098) §23.2.2.1 steps 5-6): an
 * object (a function too) by its `@@iterator` (`iteratorMethodOf`), `iterated` or `arrayLike` of it; `undefined` and
 * `null` are GetMethod's TypeError; a String's code points and a primitive's wrapper are the run-time abort for
 * `what`.
 */
export function iterableOrArrayLike(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  items: IrValueId | undefined,
  what: string,
  iterated: (items: IrValueId, length: IteratedLength) => Arm,
  arrayLike: (items: IrValueId) => Arm,
): Arm {
  if (items === undefined) return (r) => typeErrorAnswer(b, instr, "undefined is not iterable", r);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "undefined" || kind === "null") return typeErrorAnswer(b, instr, `${kind} is not iterable`, r);
    if (!isOrdinaryObject(kind) && kind !== "function") return b.abort(instr, `${what} over ${article(kind)}`, r);
    const walk = (length: IteratedLength) => iterated(items, length);
    return iteratorMethodOf(b, instr, items, kind, what, walk, arrayLike(items))(r);
  };
  return (r) => b.kindChain(instr, items, r, arm, b.kinds.kindsOf(items), CARRIER);
}

/**
 * The Mapping of a `from`'s `mapfn` and `thisArg` (the arguments after the first; §23.1.2.1 steps 2-3, (#8098)
 * §23.2.2.1 step 3), then `then` of it: a `mapfn` that is neither `undefined` nor callable is the TypeError before
 * any element is read; a callable one is called with `thisArg`, each value and its index.
 */
export function mapperOf(b: ObjectStaticBuilders, call: BuiltinCall, method: string, then: (map: Mapping) => Arm): Arm {
  const {
    instr,
    args: [, mapfn, thisArg],
  } = call;
  if (mapfn === undefined) return then((value, _, mapped) => [carried(value, mapped)]);
  const [absent, valid, receiver] = [b.fresh(), b.fresh(), b.fresh()];
  const callable = b.holds(instr, mapfn, ["function"]);
  const map: Mapping = (value, index, mapped) => {
    const boxed = b.fresh();
    const invoke: Arm = (r) => [
      b.intrinsic(instr, "js.number.box", [index], boxed),
      ...callbackCall(b, instr, method, mapfn, receiver, [value, boxed], r),
    ];
    return [b.branch(callable.cond, invoke, (r) => [carried(value, r)], mapped, CARRIER)];
  };
  return (r) => [
    ...b.anyKind(instr, ["undefined"], mapfn, absent),
    ...callable.instrs,
    { kind: "binary", op: "i32.or", lhs: absent, rhs: callable.cond, result: valid, resultType: BOOLEAN },
    thisArg === undefined ? b.intrinsic(instr, "js.value.undefined", [], receiver) : carried(thisArg, receiver),
    b.branch(
      valid,
      then(map),
      (s) => typeErrorAnswer(b, instr, `${method}: the mapper is not a function`, s),
      r,
      CARRIER,
    ),
  ];
}

/** Array.from(items, mapfn, thisArg) (§23.1.2.1): {@link mapperOf}, then {@link iterableOrArrayLike}. */
export const arrayFrom = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] =>
  mapperOf(b, call, FROM, (map) =>
    iterableOrArrayLike(
      b,
      call.instr,
      call.args[0],
      FROM,
      (items, length) => fromIterated(b, call, { items, map })(length),
      (items) => fromArrayLike(b, call, { items, map }),
    ),
  )(result);

/**
 * Array.of(...items) (§23.1.2.3): the result of the argument count, each argument defined at its index, then
 * `length` Set to the count. A call through the realm's built-in caller reads its arguments from the caller's vector.
 */
export function arrayOf(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const [count, boxed, array, descriptor] = Array.from({ length: 4 }, b.fresh);
  const lengthKey = namedKey(b, LENGTH);
  const items = callArguments(b, "Array.of index", call, count);
  return [
    items.count,
    b.intrinsic(instr, "js.number.box", [count], boxed),
    ...created(b, call, [boxed], count)(array),
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    ...items.each((value, index) => {
      const key = b.fresh();
      return [...indexKey(b, index, key), defineAt(array, key, value, descriptor)];
    }),
    ...lengthKey.instrs,
    ...setLength(b, instr, "Array.of", array, lengthKey.key, count),
    carried(array, result),
  ];
}
