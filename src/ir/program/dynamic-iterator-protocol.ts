// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8097) The iterator protocol over a program's iterator (§7.4) in the dynamic-value legalization: GetIteratorFromMethod
 * ({@link iteratorFromMethod}), the record of an iterator that is its own (%IteratorPrototype%[@@iterator], {@link
 * selfIterator}), and the loop of IteratorStepValue whose consumer steps close the iterator when they throw
 * ({@link forEachIteratorValue}, IfAbruptCloseIterator). A built-in that iterates asks `iteratorMethodOf`
 * (`dynamic-for-of.ts`), which answers this protocol or the default array iterator's walk over indices.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import {
  ARRAY_ITERATOR_PROTOTYPE_ID,
  ITERATOR_OBJECT_FAMILIES,
  ITERATOR_OBJECT_KINDS,
  ITERATOR_PROTOTYPE_ID,
  iteratorNextId,
  type IteratorObjectKind,
  OBJECT_PROTOTYPE_ID,
  realmMethodId,
} from "./builtin-prototype-keys.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { arrayIteratorNext } from "./dynamic-array-iterators.js";
import { collectionIteratorNext } from "./dynamic-collection-iterators.js";
import { stringIteratorNext } from "./dynamic-string-iterators.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { generatorMethod } from "./dynamic-generators.js";
import { attempt, callbackCall, getNamed, namedKey, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, holdsIteratorPrototype, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/** An Iterator Record (§7.4.1): the iterator and the `next` method GetIterator read once. */
export interface IteratorRecord {
  readonly iterator: IrValueId;
  readonly next: IrValueId;
}

/** The steps of one value an iteration yields, and the Number count of the values before it. */
export type ValueStep = (value: IrValueId, index: IrValueId) => IrInstr[];

/** A record and the instructions that read it. */
export interface RecordRead {
  readonly instrs: IrInstr[];
  readonly record: IteratorRecord;
}

/** A built-in method a protocol step runs in place: its catalog id and its algorithm. */
type InPlaceMethod = readonly [id: string, algorithm: (call: InPlaceCall, result: IrValueId) => IrInstr[]];

type NextAlgorithm = (b: ObjectStaticBuilders, call: InPlaceCall, result: IrValueId) => IrInstr[];
/** The `next` of an iterator object family: its catalog id and its algorithm. */
type IteratorNext = readonly [id: string, next: NextAlgorithm];

/** (#8114, #8126, #8129) The `next` of the iterator objects of each kind. */
const ITERATOR_NEXTS: Readonly<Record<IteratorObjectKind, NextAlgorithm>> = {
  Array: arrayIteratorNext,
  Map: (b, call, r) => collectionIteratorNext(b, "Map", call, r),
  Set: (b, call, r) => collectionIteratorNext(b, "Set", call, r),
  String: stringIteratorNext,
};

/** The `next` of each iterator object family the program holds. */
export const heldIteratorNexts = (program: LegalizationProgram): readonly IteratorNext[] =>
  ITERATOR_OBJECT_KINDS.filter((kind) => holdsFamily(program, ITERATOR_OBJECT_FAMILIES[kind])).map(
    (kind): IteratorNext => [iteratorNextId(kind), ITERATOR_NEXTS[kind]],
  );

/**
 * The built-in methods the protocol's `name` runs in place (the realm's caller holds such a method only where the
 * source names it as a value): (#8038) %GeneratorPrototype%'s, (#8119) each iterator object's `next`.
 */
function inPlaceMethods(b: ObjectStaticBuilders, name: "next" | "return"): readonly InPlaceMethod[] {
  const generator: InPlaceMethod = [
    realmMethodId("GeneratorPrototype", name),
    (call, r) => generatorMethod(b, name, call, r),
  ];
  return [
    ...(holdsFamily(b.program, "generator") ? [generator] : []),
    ...(name === "next"
      ? heldIteratorNexts(b.program).map(([id, next]): InPlaceMethod => [id, (call, r) => next(b, call, r)])
      : []),
  ];
}

/**
 * Call(`method`, `iterator`) of the protocol's `name`: a built-in of {@link inPlaceMethods} runs in place where
 * `method` is it, any other method through the caller.
 */
function protocolCall(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  name: "next" | "return",
  method: IrValueId,
  iterator: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const call: Arm = (r) => callbackCall(b, instr, what, method, iterator, [], r);
  const builtin: InPlaceCall = { instr, receiver: iterator, args: [], detached: true };
  const tests = inPlaceMethods(b, name).map(
    ([id, algorithm]) =>
      () =>
        identityTest(b, instr, id, method, (r) => algorithm(builtin, r)),
  );
  return builtinMethodChain(b, tests, call, CARRIER)(result);
}

/** `value` into `result` where it is an Object, else the TypeError `message`. */
function requireObject(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, message: string, result: IrValueId) {
  const object = holdsObject(b, instr, value);
  return [
    ...object.instrs,
    b.branch(
      object.cond,
      (r) => [carried(value, r)],
      (r) => typeErrorAnswer(b, instr, message, r),
      result,
      CARRIER,
    ),
  ];
}

/** GetIteratorFromMethod (§7.4.3) steps 1-2: Call(`method`, `object`), which must answer an Object, into `result`. */
export function iteratorFromMethod(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  object: IrValueId,
  method: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const answer = b.fresh();
  return [
    ...callbackCall(b, instr, what, method, object, [], answer),
    ...requireObject(b, instr, answer, "Result of the Symbol.iterator method is not an object", result),
  ];
}

/** The record of the iterator `iterator` answers: its `next` read once (§7.4.3 steps 3-4). */
export function recordOf(b: ObjectStaticBuilders, iterator: Arm): RecordRead {
  const object = b.fresh();
  const self = selfIterator(b, object);
  return { record: self.record, instrs: [...iterator(object), ...self.instrs] };
}

/** The record of `iterator` as its own iterator (§27.1.2.1 %IteratorPrototype%[@@iterator] returns `this`). */
export function selfIterator(b: ObjectStaticBuilders, iterator: IrValueId): RecordRead {
  const next = b.fresh();
  const read = getNamed(b, iterator, "next", next);
  return { record: { iterator, next }, instrs: [...read.instrs, read.get] };
}

/** `steps`, and where they throw, `close` before the error is rethrown (IfAbruptCloseIterator, §7.4.13). */
function closingOnThrow(b: ObjectStaticBuilders, what: string, close: IrInstr[], steps: IrInstr[]): IrInstr {
  return attempt(b, `${what} step error`, steps, (error) => [
    ...close,
    { kind: "throw", value: error, result: null, resultType: null },
  ]);
}

/** The completion an iterator is closed with: IteratorClose's `completion` (§7.4.11). */
export type CloseCompletion = "normal" | "throw";

/**
 * IteratorClose(`iterator`, `completion`) (§7.4.11): `return` is read and called where it is neither `undefined` nor
 * `null`. Of a throw completion, what either throws gives way to the original error, as does a non-Object answer; of
 * a normal one, both throw, and so does a non-Object answer.
 */
export function closeIterator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  iterator: IrValueId,
  completion: CloseCompletion,
): IrInstr[] {
  const [method, absent, answer] = [b.fresh(), b.fresh(), b.fresh()];
  const read = getNamed(b, iterator, "return", method);
  const call = protocolCall(b, instr, what, "return", method, iterator, answer);
  const close = [
    ...read.instrs,
    read.get,
    ...b.anyKind(instr, ["undefined", "null"], method, absent),
    statementIf(
      absent,
      [],
      completion === "throw"
        ? call
        : [...call, ...requireObject(b, instr, answer, "Iterator result is not an object", b.fresh())],
    ),
  ];
  return completion === "throw" ? [attempt(b, `${what} return error`, close, () => [])] : close;
}

/** The first prototype on a default array iterator's chain that each family holds, in the order of the chain. */
const DEFAULT_ITERATOR_ROOTS: readonly (readonly [holds: (program: LegalizationProgram) => boolean, id: string])[] = [
  [(program) => holdsFamily(program, "arrayIterator"), ARRAY_ITERATOR_PROTOTYPE_ID],
  [holdsIteratorPrototype, ITERATOR_PROTOTYPE_ID],
  [(program) => holdsFamily(program, "object"), OBJECT_PROTOTYPE_ID],
];

/**
 * IteratorClose of a default array iterator, which this lowering never builds (it walks the indices in its place): a
 * `return` the iterator inherits is one on %ArrayIteratorPrototype%'s chain where the program holds (#8119) array
 * iterators, %IteratorPrototype%'s where it holds another iterator family (generators, (#8126) Map and Set iterators),
 * Object.prototype's alone where it holds none, and none where it cannot obtain the root either (it holds no Object
 * family). Its call needs the iterator object: a `return` there is the run-time abort, else the close does nothing.
 */
export function closeDefaultIterator(b: ObjectStaticBuilders, instr: IrInstr, what: string): IrInstr[] | undefined {
  const id = DEFAULT_ITERATOR_ROOTS.find(([holds]) => holds(b.program))?.[1];
  if (id === undefined) return undefined;
  const [prototype, inherited] = [b.fresh(), b.fresh()];
  const key = namedKey(b, "return");
  return [
    ...b.realmIntrinsic(id, prototype),
    ...key.instrs,
    realmCall("js.object.has", [prototype, key.key], inherited),
    statementIf(
      inherited,
      b.abort(instr, `${what} closing an iterator whose \`return\` the program defined`, b.fresh()),
    ),
  ];
}

/** `steps` of a default array iterator's step, which close it where they throw ({@link closeDefaultIterator}). */
export function closingDefaultIterator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  steps: IrInstr[],
): IrInstr[] {
  const close = closeDefaultIterator(b, instr, what);
  return close ? [closingOnThrow(b, what, close, steps)] : steps;
}

/**
 * IteratorNext, then IteratorComplete (§7.4.8, §7.4.9) of `record`: `next` is called, and its answer, which must be an
 * Object, is `answer`; `proceed` holds where ToBoolean of its `done` does not.
 */
export function iteratorStep(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  { iterator, next }: IteratorRecord,
  answer: IrValueId,
  proceed: IrValueId,
): IrInstr[] {
  const [called, done, truthy] = [b.fresh(), b.fresh(), b.fresh()];
  const readDone = getNamed(b, answer, "done", done);
  return [
    ...protocolCall(b, instr, what, "next", next, iterator, called),
    ...requireObject(b, instr, called, "Iterator result is not an object", answer),
    ...readDone.instrs,
    readDone.get,
    b.intrinsic(instr, "js.value.to_boolean", [done], truthy),
    { kind: "unary", op: "i32.eqz", rand: truthy, result: proceed, resultType: BOOLEAN },
  ];
}

/**
 * `step` of each value `record` yields (§7.4.10 IteratorStepValue in a loop): the loop ends where {@link iteratorStep}
 * does not proceed, else `step` runs on Get(answer, "value"). What `step` throws closes the iterator
 * ({@link closingOnThrow}); what the protocol's own steps throw does not. The count of values lives in the slot
 * `${what} index`.
 */
export function forEachIteratorValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  record: IteratorRecord,
  step: ValueStep,
): IrInstr[] {
  const answerSlot = b.slot(`${what} iterator result`, { kind: "externref" });
  const countSlot = b.slot(`${what} index`, { kind: "f64" });
  const [zero, answer, proceed, current, value, index, following] = Array.from({ length: 7 }, b.fresh);
  const readValue = getNamed(b, current, "value", value);
  return [
    numberConst(0, zero),
    writeSlot(countSlot, zero),
    {
      kind: "while.loop",
      cond: [...iteratorStep(b, instr, what, record, answer, proceed), writeSlot(answerSlot, answer)],
      condValue: proceed,
      body: [
        readSlot(answerSlot, current, CARRIER),
        ...readValue.instrs,
        readValue.get,
        readSlot(countSlot, index),
        closingOnThrow(b, what, closeIterator(b, instr, what, record.iterator, "throw"), step(value, index)),
        ...successor(b, index, following),
        writeSlot(countSlot, following),
      ],
      result: null,
      resultType: null,
    },
  ];
}
