// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7839) A for-of over a dynamic value on the Prepared path, run as %ArrayIteratorPrototype%.next runs it
 * (§23.1.5.2.1): the front end loops over the indices with an ordinary [[Get]] per step and asks the two helpers
 * expanded here.
 *
 * - `IR_DYN_FOR_OF_ARRAY` (`dynamic-for-of-helper.ts`) is GetIterator's precondition (§7.4.2), answered by
 *   {@link iteratorMethodOf}: an object whose `@@iterator` is the default array iterator passes through, and one without
 *   `@@iterator`, `undefined` and `null` are GetIterator's TypeError. Every other value is the named run-time abort:
 *   its iteration (a String's code points, a TypedArray's, a user iterator) has no lowering yet.
 * - `IR_DYN_LENGTH_OF_ARRAY_LIKE` is LengthOfArrayLike (§7.3.18), which `next` reads on every step.
 *
 * (#8083) {@link iteratorMethodOf} also answers a built-in that reads an object without an iterator as an array-like
 * (Array.from, a TypedArray constructor), and (#8097) {@link forEachIterated} one that iterates (the Map and Set
 * constructors, the Promise combinators), each over a default iterator's indices or a program iterator's protocol
 * (`dynamic-iterator-protocol.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  ASYNC_GENERATOR_PROTOTYPE_ID,
  ASYNC_ITERATOR_PROTOTYPE_ID,
} from "../../runtime/contracts/native-realm-catalog.js";
import {
  ARRAY_ITERATOR_NEXT_ID,
  ARRAY_ITERATOR_PROTOTYPE_ID,
  COLLECTION_DEFAULT_ITERATION,
  COLLECTION_ITERATOR_KINDS,
  DEFAULT_ITERATORS,
  GENERATOR_PROTOTYPE_ID,
  ITERATOR_PROTOTYPE_ID,
  REALM_BRAND,
  TYPED_ARRAY_PROTOTYPE_ID,
  type IterationKind,
  type IteratorObjectKind,
} from "./builtin-prototype-keys.js";
import { byIndexedFamily, iteratedLength, lengthOfArrayLike, type IndexedFamily } from "./dynamic-array-like.js";
import { createIteratorObject } from "./dynamic-iterator-objects.js";
import { createStringIterator } from "./dynamic-string-iterators.js";
import { branded, builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { getIndex } from "./dynamic-index-operations.js";
import { slotLoop, successor } from "./dynamic-index-loop.js";
import {
  closingDefaultIterator,
  forEachIteratorValue,
  iteratorFromMethod,
  recordOf,
  selfIterator,
  type RecordRead,
  type ValueStep,
} from "./dynamic-iterator-protocol.js";
import { keyPathReaches, unmodelledKeyPath, wellKnownSymbolGet } from "./dynamic-member-access.js";
import { primitiveBase } from "./dynamic-member-reads.js";
import { objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import {
  IS_OBJECT,
  article,
  holdsFamily,
  holdsIteratorPrototype,
  isOrdinaryObject,
  type CarrierKind,
} from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";

type Call = Extract<IrInstr, { kind: "call" }>;

const ARRAY_PROTOTYPE = "%Array.prototype%";
const STRING_PROTOTYPE = "%String.prototype%";

/** `IR_DYN_FOR_OF_ARRAY(value)`: `value` where its iterator is the realm array's default one. */
export const dynamicForOfArray = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  defaultIteratedArray(b, instr, instr.args[0]!, instr.result!);

/**
 * GetIterator (§7.4.4) of `value` at `instr`, for `what`, into `result` by `iterated` ({@link iteratorMethodOf}):
 * `undefined`, `null` and an object without `@@iterator` are its TypeError.
 */
export function getIterator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  what: string,
  iterated: Iterated,
  result: IrValueId,
): IrInstr[] {
  return byIterableKind(b, instr, value, what, syncIterationOf(b, instr, value, what, iterated))(result);
}

/** GetIterator's sync iteration of `value`, by its kind: an object without `@@iterator` is the TypeError. */
export const syncIterationOf =
  (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, what: string, iterated: Iterated) =>
  (kind: CarrierKind): Arm =>
    iteratorMethodOf(b, instr, value, kind, what, iterated, (r) =>
      typeErrorAnswer(b, instr, "object is not iterable", r),
    );

/**
 * GetMethod(`value`, @@iterator)'s dispatch on the kind of `value` (§7.3.10), for `what`: `undefined` and `null` are
 * its TypeError, an object (a function or a proxy too) and (#8129) a String where the program holds String iterators are
 * `iterate`'s, other primitives read through the wrapper prototype or root the program can reach.
 */
export function byIterableKind(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  what: string,
  iterate: (kind: CarrierKind) => Arm,
): Arm {
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "undefined" || kind === "null") return typeErrorAnswer(b, instr, `${kind} is not iterable`, r);
    return kind !== "string" || holdsFamily(b.program, "stringIterator")
      ? iterate(kind)(r)
      : b.abort(instr, `${what} over ${article(kind)}`, r);
  };
  return (r) => b.answeringProxies.kindChain(instr, value, r, arm, b.kinds.kindsOf(value), CARRIER);
}

/**
 * GetIterator's precondition (the module doc) of `value` at `instr`: `value` itself into `result`, where its iterator
 * is the default array iterator. Any other iterator is the run-time abort: the front end's step reads indices.
 */
export function defaultIteratedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const abort: Arm = (r) => b.abort(instr, "for-of over a value whose iterator the realm does not run", r);
  const iterated = (_: ValueLoop, family: IteratedFamily): Arm =>
    family === "array" ? (r) => [carried(value, r)] : abort;
  return getIterator(b, instr, value, "for-of", iterated, result);
}

/**
 * (#8097) `step` of each value `iterable` yields (GetIterator, then IteratorStepValue until done), for `what`: a
 * default iterator's walk over indices or a program iterator's protocol, whose `step` closes it where it throws.
 * The kind chain joins its arms at a value: the loop answers `undefined`, which no caller reads.
 */
export function forEachIterated(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  what: string,
  step: ValueStep,
): IrInstr[] {
  const iterated =
    (values: ValueLoop): Arm =>
    (r) => [...values(step), b.intrinsic(instr, "js.value.undefined", [], r)];
  return getIterator(b, instr, iterable, what, iterated, b.fresh());
}

/** `IR_DYN_LENGTH_OF_ARRAY_LIKE(array)`: the Number LengthOfArrayLike of an array the precondition passed. */
export function dynamicLengthOfArrayLike(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  return lengthOfArrayLike(b, instr, instr.args[0]!, instr.result!).instrs;
}

/** The loop that runs `step` on each value an iteration yields. */
export type ValueLoop = (step: ValueStep) => IrInstr[];

/**
 * The iterator GetIterator found: an Array's or a TypedArray's default one, whose `next` walks the indices, or
 * (#8097) a program's iterator, run by the protocol (`dynamic-iterator-protocol.ts`).
 */
export type IteratedFamily = IndexedFamily | "iterator";

/**
 * What GetIterator found, for its consumer: the loop over the values and the iterator's family, and (#8109) for a
 * program's iterator the reads of its record, which a front-end loop keeps across its steps.
 */
export type Iterated = (values: ValueLoop, family: IteratedFamily, record?: () => RecordRead) => Arm;

/**
 * The values of `object` as its default array iterator yields them: on each step LengthOfArrayLike (`length`), then
 * Get of the index while it is below; the index lives in the slot `${what} index`. What `step` throws closes the
 * iterator (`closingDefaultIterator`).
 */
const indexedValues =
  (b: ObjectStaticBuilders, instr: IrInstr, what: string, object: IrValueId, family: IndexedFamily): ValueLoop =>
  (step) => {
    const zero = b.fresh();
    const below = (index: IrValueId, inside: IrValueId): IrInstr[] => {
      const end = b.fresh();
      return [
        ...iteratedLength(b, instr, family)(object, end),
        { kind: "binary", op: "f64.lt", lhs: index, rhs: end, result: inside, resultType: BOOLEAN },
      ];
    };
    return [
      numberConst(0, zero),
      ...slotLoop(b, b.slot(`${what} index`, { kind: "f64" }), zero, below, (index, next) => {
        const value = b.fresh();
        return [
          ...getIndex(b, object, index, value),
          ...closingDefaultIterator(b, instr, what, step(value, index)),
          ...successor(b, index, next),
        ];
      }),
    ];
  };

/**
 * (#8119) `then` where %ArrayIteratorPrototype%.next is the realm's own, which a default iterator's walk over indices
 * stands for, else `otherwise`: the program can reach %ArrayIteratorPrototype% only where it holds array iterators.
 */
function pristineNext(b: ObjectStaticBuilders, instr: IrInstr, then: Arm, otherwise: Arm): Arm {
  if (!holdsFamily(b.program, "arrayIterator")) return then;
  const pristine = (next: IrValueId) => () => identityTest(b, instr, ARRAY_ITERATOR_NEXT_ID, next, then);
  return (r) => {
    const [prototype, next] = [b.fresh(), b.fresh()];
    const read = getNamed(b, prototype, "next", next);
    return [
      ...b.realmIntrinsic(ARRAY_ITERATOR_PROTOTYPE_ID, prototype),
      ...read.instrs,
      read.get,
      ...builtinMethodChain(b, [pristine(next)], otherwise, CARRIER)(r),
    ];
  };
}

/** The iteration of the program's iterator `read` gives, for `iterated`: the protocol's loop over its values. */
const byProtocol =
  (b: ObjectStaticBuilders, instr: IrInstr, what: string, iterated: Iterated, read: () => RecordRead): Arm =>
  (r) =>
    iterated(
      (step) => {
        const { instrs, record } = read();
        return [...instrs, ...forEachIteratorValue(b, instr, what, record, step)];
      },
      "iterator",
      read,
    )(r);

/**
 * (#8119) GetIterator of `object` whose @@iterator is `method`, for `what`, as `iterated` consumes it: a default
 * iterator (`DEFAULT_ITERATORS`, which the realm holds wherever the program reads the key) runs in place, any other
 * method is called (GetIteratorFromMethod). Array.prototype's `values` and, on a TypedArray, %TypedArray%.prototype's walk the indices (to
 * the length of the family `object`'s brand names) while %ArrayIteratorPrototype%.next is the realm's
 * ({@link pristineNext}), else the iterator CreateArrayIterator makes runs by the protocol; %IteratorPrototype%'s
 * answers the object itself (§27.1.2.1); (#8126) Map.prototype's `entries` and Set.prototype's `values`, on a
 * collection of their kind, create its iterator, which runs by the protocol; (#8129) String.prototype's creates a
 * String iterator over ToString(`object`), which runs by the protocol, and is the one default a String (`kind`) runs in
 * place: any other method is called with it. Only an ordinary object carries a realm brand: a function or (#8687) a
 * proxy walks the indices by its own reads.
 */
export function iterationByMethod(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  what: string,
  iterated: Iterated,
  method: IrValueId,
): Arm {
  const brands = isOrdinaryObject(kind);
  const byRecord = (iterator: Arm): Arm => byProtocol(b, instr, what, iterated, () => recordOf(b, iterator));
  const fromMethod: Arm = (r) => iteratorFromMethod(b, instr, what, object, method, r);
  if (!IS_OBJECT[kind] && kind !== "string") return byRecord(fromMethod);
  const created =
    (family: IteratorObjectKind, iteration: IterationKind): Arm =>
    (r) =>
      createIteratorObject(b, family, object, iteration, r);
  // (#8126) A collection's default iterator is created in place on a collection of its kind; either way the iterator
  // runs by one protocol loop.
  const collectionTests = holdsFamily(b.program, "collectionIterator")
    ? COLLECTION_ITERATOR_KINDS.map(
        (name) => () =>
          identityTest(
            b,
            instr,
            DEFAULT_ITERATORS.get(`%${name}.prototype%`)!,
            method,
            brands
              ? branded(b, object, REALM_BRAND[name], created(name, COLLECTION_DEFAULT_ITERATION[name]), fromMethod)
              : fromMethod,
          ),
      )
    : [];
  const called = byRecord(builtinMethodChain(b, collectionTests, fromMethod, CARRIER));
  const indexed = (family: IndexedFamily): Arm =>
    pristineNext(
      b,
      instr,
      iterated(indexedValues(b, instr, what, object, family), family),
      byRecord(created("Array", "values")),
    );
  const defaults: readonly (readonly [held: boolean, owner: string, answer: Arm])[] = [
    [holdsFamily(b.program, "array"), ARRAY_PROTOTYPE, brands ? byIndexedFamily(b, object, indexed) : indexed("array")],
    [
      holdsFamily(b.program, "typedArray"),
      TYPED_ARRAY_PROTOTYPE_ID,
      brands ? branded(b, object, REALM_BRAND.typedArray, indexed("typedArray"), called) : called,
    ],
    [
      holdsIteratorPrototype(b.program),
      ITERATOR_PROTOTYPE_ID,
      byProtocol(b, instr, what, iterated, () => selfIterator(b, object)),
    ],
    // (#8129) String.prototype's creates a String iterator over ToString of its `this`, run by the protocol.
    [
      holdsFamily(b.program, "stringIterator"),
      STRING_PROTOTYPE,
      byRecord((r) => createStringIterator(b, instr, object, r)),
    ],
  ];
  const tests = defaults
    .filter(([held, owner]) => held && (kind !== "string" || owner === STRING_PROTOTYPE))
    .map(
      ([, owner, answer]) =>
        () =>
          identityTest(b, instr, DEFAULT_ITERATORS.get(owner)!, method, answer),
    );
  return builtinMethodChain(b, tests, called, CARRIER);
}

/**
 * (#8083) GetMethod(`object`, @@iterator) for a built-in that iterates an object with an iterator and reads any other as
 * an array-like (Array.from), as far as the realm answers it ({@link symbolMethodOf}). A method that is `undefined` or
 * `null` is `arrayLike`, any other answers {@link iterationByMethod}. `iterated` is told the loop over the values and the
 * family of the iterator.
 */
export const iteratorMethodOf = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  what: string,
  iterated: Iterated,
  arrayLike: Arm,
): Arm => {
  const iterate = (method: IrValueId): Arm => iterationByMethod(b, instr, object, kind, what, iterated, method);
  return symbolMethodOf(b, instr, object, kind, what, "iterator", iterate, arrayLike);
};

/** The generator families, whose objects walk through an identity-only object: the prototype the walk must reach, and the
 * one below it that holds the family's iterator symbol. */
const GENERATOR_ROOTS = [
  {
    family: "generator",
    brand: REALM_BRAND.generator,
    prototype: GENERATOR_PROTOTYPE_ID,
    holder: ITERATOR_PROTOTYPE_ID,
    symbols: ["iterator", "asyncIterator"],
  },
  {
    family: "asyncGenerator",
    brand: REALM_BRAND.asyncGenerator,
    prototype: ASYNC_GENERATOR_PROTOTYPE_ID,
    holder: ASYNC_ITERATOR_PROTOTYPE_ID,
    symbols: ["asyncIterator"],
  },
] as const;

/**
 * GetMethod(`object`, @@`name`) (§7.3.10): `absent` where the method is `undefined` or `null`, else `present` of it. A walk
 * through an identity-only object is the run-time abort for `what`, except (#8097) a generator object's that reaches its
 * family's prototype ({@link GENERATOR_ROOTS}). `kind` is the object's: a function carries no realm brand
 * (`js.object.has-brand` reads an ordinary object's flags), so it is neither a TypedArray nor a generator object;
 * (#8129) a String's method is String.prototype's, read with the String as the receiver; (#8687) a proxy's is its
 * [[Get]]'s answer (`objectOperation`, which itself stops at a member the realm lacks).
 */
export function symbolMethodOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  what: string,
  name: "iterator" | "asyncIterator",
  present: (method: IrValueId) => Arm,
  absent: Arm,
): Arm {
  const key = b.fresh();
  const byValue =
    (read: (value: IrValueId) => IrInstr[]): Arm =>
    (r) => {
      const [value, none] = [b.fresh(), b.fresh()];
      return [
        ...read(value),
        ...b.anyKind(instr, ["undefined", "null"], value, none),
        b.branch(none, absent, present(value), r, CARRIER),
      ];
    };
  const method = byValue((value) => wellKnownSymbolGet(b.memberAccess, instr, object, name, key, value));
  const modelled: Arm = (r) => {
    const path = unmodelledKeyPath(b, instr, object, key, false);
    const unknown: Arm = (s) => b.abort(instr, `${what}: an object whose @@${name} the realm does not know`, s);
    return [...path.instrs, b.branch(path.unmodelled, unknown, method, r, CARRIER)];
  };
  const inherited = (id: string) =>
    byValue((value) => {
      const prototype = b.fresh();
      return [...b.realmIntrinsic(id, prototype), realmCall("js.object.get", [prototype, key, object], value)];
    });
  if (kind === "proxy") {
    const trapped = byValue((value) => [objectOperation(b, "get", [object, key, object], value)]);
    return (r) => [...wellKnownSymbol(b, name, key), ...trapped(r)];
  }
  if (kind === "string") return (r) => [...wellKnownSymbol(b, name, key), ...inherited(STRING_PROTOTYPE)(r)];
  if (!isOrdinaryObject(kind) && kind !== "function") {
    const base = primitiveBase(b.memberAccess, kind);
    return base === undefined ? absent : (r) => [...wellKnownSymbol(b, name, key), ...inherited(base)(r)];
  }
  const reaching =
    (prototype: string, holder: string): Arm =>
    (r) => {
      const walk = keyPathReaches(b, object, prototype, key);
      return [...walk.instrs, b.branch(walk.precedes, inherited(holder), modelled, r, CARRIER)];
    };
  const generator = GENERATOR_ROOTS.filter(
    ({ family, symbols }) =>
      isOrdinaryObject(kind) && holdsFamily(b.program, family) && symbols.some((symbol) => symbol === name),
  ).reduce<Arm>(
    (otherwise, { brand, prototype, holder }) => branded(b, object, brand, reaching(prototype, holder), otherwise),
    modelled,
  );
  return (r) => [...wellKnownSymbol(b, name, key), ...generator(r)];
}
