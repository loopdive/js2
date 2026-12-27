// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8097) The iterator protocol over a program's iterator (§7.4) in the dynamic-value legalization: GetIteratorFromMethod
 * ({@link iteratorFromMethod}), the record of an iterator that is its own (%IteratorPrototype%[@@iterator], {@link
 * selfIterator}), and the loop of IteratorStepValue whose consumer steps close the iterator when they throw
 * ({@link forEachIteratorValue}, IfAbruptCloseIterator). A built-in that iterates asks `overIterable`
 * (`dynamic-iterated-values.ts`), which runs this protocol or the default array iterator's walk over indices.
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
  REALM_BRAND,
  realmMethodId,
} from "./builtin-prototype-keys.js";
import { undefinedAnswer, type InPlaceCall } from "./builtin-method-algorithms.js";
import { arrayIteratorNext } from "./dynamic-array-iterators.js";
import { collectionIteratorNext } from "./dynamic-collection-iterators.js";
import { stringIteratorNext } from "./dynamic-string-iterators.js";
import { regexpStringIteratorNext } from "./regexp-string-iterator.js";
import { builtinMethodChain, identityTest, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { doneResult, generatorMethod, generatorStepValue } from "./dynamic-generators.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import { attempt, callbackCall, namedKey, operand, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import {
  holdsFamily,
  holdsIteratorPrototype,
  sharesConverting,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { SHARED_ITERATION } from "./dynamic-shared-iteration.js";
import { sharedCall } from "./shared-function-family.js";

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
export type InPlaceMethod = readonly [id: string, algorithm: (call: InPlaceCall, result: IrValueId) => IrInstr[]];

type NextAlgorithm = (b: ObjectStaticBuilders, call: InPlaceCall, result: IrValueId) => IrInstr[];
/** The `next` of an iterator object family: its catalog id and its algorithm. */
type IteratorNext = readonly [id: string, next: NextAlgorithm];

/** (#8114, #8126, #8129) The `next` of the iterator objects of each kind. */
const ITERATOR_NEXTS: Readonly<Record<IteratorObjectKind, NextAlgorithm>> = {
  Array: arrayIteratorNext,
  Map: (b, call, r) => collectionIteratorNext(b, "Map", call, r),
  Set: (b, call, r) => collectionIteratorNext(b, "Set", call, r),
  String: stringIteratorNext,
  RegExpString: regexpStringIteratorNext,
};

/** The `next` of each iterator object family the program holds. */
export const heldIteratorNexts = (program: LegalizationProgram): readonly IteratorNext[] =>
  ITERATOR_OBJECT_KINDS.filter((kind) => holdsFamily(program, ITERATOR_OBJECT_FAMILIES[kind])).map(
    (kind): IteratorNext => [iteratorNextId(kind), ITERATOR_NEXTS[kind]],
  );

/** A method of the iterator protocol: (#8139) a `yield*` calls each, by the mode its generator was resumed in. */
export type ProtocolMethod = keyof typeof RESUME_MODE;

/**
 * The built-in methods the protocol's `name` runs in place (the realm's caller holds such a method only where the
 * source names it as a value): (#8038) %GeneratorPrototype%'s, (#8119) each iterator object's `next`.
 */
function inPlaceMethods(b: ObjectStaticBuilders, name: ProtocolMethod): readonly InPlaceMethod[] {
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
 * Whether the program's iterations call the shared steps (`dynamic-shared-iteration.ts`): where a `next` may be one of
 * several built-in ones. With one or none, a step is as short as the call.
 */
export const sharesProtocol = (b: ObjectStaticBuilders): boolean =>
  sharesConverting(b.program) && inPlaceMethods(b, "next").length > 1;

/**
 * Call(`method`, `iterator`, `args`) of the protocol's `name`: a built-in of {@link inPlaceMethods} runs in place where
 * `method` is it, as (#8401) one of `further` does, any other method through the caller.
 */
export function protocolCall(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  name: ProtocolMethod,
  method: IrValueId,
  iterator: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
  further: readonly InPlaceMethod[] = [],
): IrInstr[] {
  const call: Arm = (r) => callbackCall(b, instr, what, method, iterator, args, r);
  const builtin: InPlaceCall = { instr, receiver: iterator, args, detached: true };
  const tests = [...inPlaceMethods(b, name), ...further].map(
    ([id, algorithm]) =>
      () =>
        identityTest(b, instr, id, method, (r) => algorithm(builtin, r)),
  );
  return builtinMethodChain(b, tests, call, CARRIER)(result);
}

/** `value` into `result` where it is an Object, else the TypeError `message`. */
export function requireObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  message: string,
  result: IrValueId,
): IrInstr[] {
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

/** GetIteratorFromMethod (§7.4.3) steps 1-2 for the method `symbol`: Call(`method`, `object`), which must answer an
 * Object, into `result`. */
export function iteratorFromMethod(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  object: IrValueId,
  method: IrValueId,
  result: IrValueId,
  symbol: "iterator" | "asyncIterator" = "iterator",
): IrInstr[] {
  const answer = b.fresh();
  return [
    ...callbackCall(b, instr, what, method, object, [], answer),
    ...requireObject(b, instr, answer, `Result of the Symbol.${symbol} method is not an object`, result),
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
  const read = getNamedOf(b, iterator, "next", next);
  return { record: { iterator, next }, instrs: [...read.instrs, read.get] };
}

/** `steps`, and where they throw, `close` before the error is rethrown (IfAbruptCloseIterator, §7.4.13). */
export function closingOnThrow(b: ObjectStaticBuilders, what: string, close: IrInstr[], steps: IrInstr[]): IrInstr {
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
  if (!sharesProtocol(b)) return closeInPlace(b, instr, what, iterator, completion);
  const helper = SHARED_ITERATION.helperOf(completion === "throw" ? "close_throw" : "close");
  return [sharedCall(instr, helper, [iterator], b.fresh(), CARRIER)];
}

/** {@link closeIterator}, written out. */
export function closeInPlace(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  iterator: IrValueId,
  completion: CloseCompletion,
): IrInstr[] {
  const [method, absent, answer] = [b.fresh(), b.fresh(), b.fresh()];
  const read = getNamedOf(b, iterator, "return", method);
  const call = protocolCall(b, instr, what, "return", method, iterator, [], answer);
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

const defaultIteratorRoot = (b: ObjectStaticBuilders): string | undefined =>
  b.program.arrayIterationIsRealms ? undefined : DEFAULT_ITERATOR_ROOTS.find(([holds]) => holds(b.program))?.[1];

/**
 * GetMethod(`name`) of a default array iterator, which this lowering never builds (it walks the indices in its place):
 * a method the iterator inherits is one on %ArrayIteratorPrototype%'s chain where the program holds (#8119) array
 * iterators, %IteratorPrototype%'s where it holds another iterator family (generators, (#8126) Map and Set iterators),
 * Object.prototype's alone where it holds none, and none where it cannot obtain the root either (it holds no Object
 * family). Its call needs the iterator object: such a method is the run-time abort `doing`, else there is none.
 */
function defaultIteratorMethod(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: ProtocolMethod,
  doing: string,
): IrInstr[] | undefined {
  const id = defaultIteratorRoot(b);
  if (id === undefined) return undefined;
  const [prototype, inherited] = [b.fresh(), b.fresh()];
  const key = namedKey(b, name);
  return [
    ...b.realmIntrinsic(id, prototype),
    ...key.instrs,
    realmCall("js.object.has", [prototype, key.key], inherited),
    statementIf(inherited, b.abort(instr, doing, b.fresh())),
  ];
}

/** IteratorClose of a default array iterator: its `return` the program defined is the run-time abort. */
export const defaultCloseInPlace = (b: ObjectStaticBuilders, instr: IrInstr, what: string): IrInstr[] | undefined =>
  defaultIteratorMethod(b, instr, "return", `${what} closing an iterator whose \`return\` the program defined`);

/**
 * {@link defaultCloseInPlace}, by the shared function where the program's iterations have one. A site that calls it builds
 * no close of its own, which would record an abort the program does not hold.
 */
export function closeDefaultIterator(b: ObjectStaticBuilders, instr: IrInstr, what: string): IrInstr[] | undefined {
  if (!sharesProtocol(b)) return defaultCloseInPlace(b, instr, what);
  if (defaultIteratorRoot(b) === undefined) return undefined;
  return [sharedCall(instr, SHARED_ITERATION.helperOf("close_default"), [], b.fresh(), CARRIER)];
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
  if (!sharesProtocol(b)) return stepInPlace(b, instr, what, { iterator, next }, answer, proceed);
  const [stepped, ended] = [b.fresh(), b.fresh()];
  return [
    sharedCall(instr, SHARED_ITERATION.helperOf("step"), [iterator, next], stepped, CARRIER),
    ...b.anyKind(instr, ["undefined"], stepped, ended),
    { kind: "unary", op: "i32.eqz", rand: ended, result: proceed, resultType: BOOLEAN },
    carried(stepped, answer),
  ];
}

/** {@link iteratorStep}, written out. */
export function stepInPlace(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  { iterator, next }: IteratorRecord,
  answer: IrValueId,
  proceed: IrValueId,
): IrInstr[] {
  const [called, done, truthy] = [b.fresh(), b.fresh(), b.fresh()];
  const readDone = getNamedOf(b, answer, "done", done);
  return [
    ...protocolCall(b, instr, what, "next", next, iterator, [], called),
    ...requireObject(b, instr, called, "Iterator result is not an object", answer),
    ...readDone.instrs,
    readDone.get,
    b.intrinsic(instr, "js.value.to_boolean", [done], truthy),
    { kind: "unary", op: "i32.eqz", rand: truthy, result: proceed, resultType: BOOLEAN },
  ];
}

/** Get(answer, "value") of the answer of `step`, and whether it came into `came`; `undefined` where it did not. */
const valueOfResult =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    what: string,
    record: IteratorRecord,
    step: typeof iteratorStep,
    came: IrValueId,
  ): Arm =>
  (r) => {
    const answer = b.fresh();
    const read: Arm = (value) => {
      const get = getNamedOf(b, answer, "value", value);
      return [...get.instrs, get.get];
    };
    return [...step(b, instr, what, record, answer, came), b.branch(came, read, undefinedAnswer(b, instr), r, CARRIER)];
  };

/**
 * IteratorStepValue (§7.4.10) of `record` into `value`, and whether it came into `proceed`; `value` is `undefined` where
 * the iterator is done. (#9598) A generator is stepped without a result object, any other by {@link valueOfResult}.
 */
function steppedValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  record: IteratorRecord,
  step: typeof iteratorStep,
  value: IrValueId,
  proceed: IrValueId,
): IrInstr[] {
  const byResult = (came: IrValueId) => valueOfResult(b, instr, what, record, step, came);
  if (!holdsFamily(b.program, "generator") || b.program.objects.delegatesYield) return byResult(proceed)(value);
  const cameSlot = b.slot(`${what} value came`, { kind: "i32" });
  const writing =
    (steps: (came: IrValueId) => Arm): Arm =>
    (r) => {
      const came = b.fresh();
      return [...steps(came)(r), writeSlot(cameSlot, came)];
    };
  const receiver = { instr, receiver: record.iterator, detached: true };
  const resume = writing((came) => (r) => generatorStepValue(b, instr, record.iterator, r, came));
  const pristine = identityTest(b, instr, realmMethodId("GeneratorPrototype", "next"), record.next, (r) =>
    requireReceiverBrand(b, receiver, REALM_BRAND.generator, "[Generator]", "next", resume, r),
  );
  return [
    ...builtinMethodChain(b, [() => pristine], writing(byResult), CARRIER)(value),
    readSlot(cameSlot, proceed, BOOLEAN),
  ];
}

/** {@link steppedValue}, then `proceeds` with the value, or `ends` where the iterator is done. */
export function iteratorStepValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  record: IteratorRecord,
  proceeds: (value: IrValueId) => IrInstr[],
  ends: IrInstr[] = [],
): IrInstr[] {
  const [value, proceed] = [b.fresh(), b.fresh()];
  return [
    ...steppedValue(b, instr, what, record, iteratorStep, value, proceed),
    statementIf(proceed, proceeds(value), ends),
  ];
}

/**
 * `step` of each value `record` yields (§7.4.10 IteratorStepValue in a loop): the loop ends where {@link iteratorStep}
 * does not proceed, else `step` runs on the value. What `step` throws closes the iterator
 * ({@link closingOnThrow}); what the protocol's own steps throw does not. The count of values lives in the slot
 * `${what} index`. (#8358) `stop`: a Boolean `step` defines; where it holds, that value is the loop's last and the
 * iterator is closed.
 */
export function forEachIteratorValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  record: IteratorRecord,
  step: ValueStep,
  stop?: IrValueId,
): IrInstr[] {
  const valueSlot = b.slot(`${what} iterator value`, { kind: "externref" });
  const countSlot = b.slot(`${what} index`, { kind: "f64" });
  const [zero, stepped, proceed, value, index, following] = Array.from({ length: 6 }, b.fresh);
  // A call in each step would cost the loop of a built-in, which the program holds once, up to a sixth of its speed.
  const advance: Arm = (r) => [
    ...steppedValue(b, instr, what, record, stepInPlace, stepped, r),
    writeSlot(valueSlot, stepped),
  ];
  const loop = (cond: IrInstr[], steps: IrInstr[]): IrInstr[] => [
    numberConst(0, zero),
    writeSlot(countSlot, zero),
    {
      kind: "while.loop",
      cond,
      condValue: proceed,
      body: [
        readSlot(valueSlot, value, CARRIER),
        readSlot(countSlot, index),
        closingOnThrow(b, what, closeIterator(b, instr, what, record.iterator, "throw"), steps),
        ...successor(b, index, following),
        writeSlot(countSlot, following),
      ],
      result: null,
      resultType: null,
    },
  ];
  if (stop === undefined) return loop(advance(proceed), step(value, index));
  const stopSlot = b.slot(`${what} stopped`, { kind: "i32" });
  const [clear, stopped, closes] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    booleanConst(false, clear),
    writeSlot(stopSlot, clear),
    ...loop(
      [
        readSlot(stopSlot, stopped, BOOLEAN),
        b.branch(stopped, (r) => [booleanConst(false, r)], advance, proceed, BOOLEAN),
      ],
      [...step(value, index), writeSlot(stopSlot, stop)],
    ),
    readSlot(stopSlot, closes, BOOLEAN),
    statementIf(closes, closeIterator(b, instr, what, record.iterator, "normal")),
  ];
}

/** The done result of `received`, or of `undefined` without one. */
function doneOf(b: ObjectStaticBuilders, instr: IrInstr, received: IrValueId | undefined, result: IrValueId) {
  const value = operand(b, instr, received);
  return [...value.instrs, ...doneResult(b, instr, value.value, result)];
}

/** (#8139) The protocol violation of a `yield*` whose iterator has no `throw`, after `close` closed it. */
export const missingThrow = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  close: IrInstr[],
  result: IrValueId,
): IrInstr[] => [...close, ...typeErrorAnswer(b, instr, "The iterator does not provide a 'throw' method", result)];

/** What a call of an iterator's method does by its protocol: sync, or (#8401) async, whose answer is awaited first. */
export interface MethodProtocol {
  /** The answer where the iterator has no such method. */
  readonly missing: Arm;
  /** The answer is checked to be an Object at once. */
  readonly checked: boolean;
  /** Built-in methods to run in place besides {@link inPlaceMethods}. */
  readonly further?: readonly InPlaceMethod[];
}

/**
 * Call of the method `name` of `record`'s iterator with `args` into `result`. The record holds `next`; a `throw` or
 * `return` is read first (GetMethod).
 */
export function iteratorMethodCall(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  name: ProtocolMethod,
  record: IteratorRecord,
  args: readonly IrValueId[],
  { missing, checked, further }: MethodProtocol,
  result: IrValueId,
): IrInstr[] {
  const call =
    (method: IrValueId): Arm =>
    (r) => {
      const answer = checked ? b.fresh() : r;
      return [
        ...protocolCall(b, instr, what, name, method, record.iterator, args, answer, further),
        ...(checked ? requireObject(b, instr, answer, "Iterator result is not an object", r) : []),
      ];
    };
  if (name === "next") return call(record.next)(result);
  const [method, absent] = [b.fresh(), b.fresh()];
  const read = getNamedOf(b, record.iterator, name, method);
  return [
    ...read.instrs,
    read.get,
    ...b.anyKind(instr, ["undefined", "null"], method, absent),
    b.branch(absent, missing, call(method), result, CARRIER),
  ];
}

/**
 * (#8139) One step of a `yield*` (YieldExpression : yield * AssignmentExpression, step 7) over `record`, resumed by
 * `name`: Call of the iterator's method with «`received`», whose answer must be an Object, into `result`. A `throw` or
 * `return` is read first (GetMethod): without a `throw`, the iterator is closed and the protocol violation thrown;
 * without a `return`, the answer is the done result of `received`, which the generator then returns. (#8401) Without
 * `received` the call has no argument; `lacking` runs first where there is no such method.
 */
export function delegateStep(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  name: ProtocolMethod,
  record: IteratorRecord,
  received: IrValueId | undefined,
  result: IrValueId,
  lacking: IrInstr[] = [],
): IrInstr[] {
  const missing: Arm = (r) => [
    ...lacking,
    ...(name === "throw"
      ? missingThrow(b, instr, closeIterator(b, instr, what, record.iterator, "normal"), r)
      : doneOf(b, instr, received, r)),
  ];
  const args = received === undefined ? [] : [received];
  return iteratorMethodCall(b, instr, what, name, record, args, { missing, checked: true }, result);
}

/**
 * (#8139) The step of a `yield*` over a default array iterator ({@link defaultIteratorMethod}) resumed by `throw` or
 * `return`, which it has neither of: the protocol violation after its close, or the done result of `received`. A
 * method the program defined on its chain is the run-time abort.
 */
export function delegateDefaultStep(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  name: "throw" | "return",
  received: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const read = (method: typeof name): IrInstr[] =>
    defaultIteratorMethod(
      b,
      instr,
      method,
      `${what} delegating to an iterator whose \`${method}\` the program defined`,
    ) ?? [];
  if (name === "return") return [...read("return"), ...doneOf(b, instr, received, result)];
  return [...read("throw"), ...missingThrow(b, instr, closeDefaultIterator(b, instr, what) ?? [], result)];
}
