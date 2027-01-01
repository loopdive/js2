// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the runtime operations do. An operation that is not here counts as code the IR does not see. Each entry holds for
 * every value its contract admits (`ordinary-object-callables.ts`): `ordinary` objects and function objects, never a
 * proxy, whose traps the callers dispatch first.
 *
 * What the runtime writes on its own account is not listed, because no program can tell: the hash and the cached place of
 * a key, the flat form of a joined string, a realm function that is made when it is first asked for.
 */
import { perArrayLiteral } from "../../shared/contracts/array-literals.js";
import { closureInvocationKind, type ClosureInvocationKind } from "../core/closure-invocation-callables.js";
import { IR_ASYNC_NUMBER_TO_STRING_FN } from "../core/async-callables.js";
import { KIND_QUESTIONS } from "../core/intrinsics.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { IrInstr } from "../core/nodes.js";
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { memoryOf, NO_MEMORY, type IrMemory } from "./memory-kinds.js";

export interface RuntimeOperation {
  readonly reads: IrMemory;
  readonly writes: IrMemory;
  readonly creates: boolean;
  readonly throws: boolean;
  /**
   * (#9857) Which functions of the program it runs on top: any that is a value, a getter or setter, if the program has
   * one, or the `valueOf` of what becomes the length of an array. What those do, only an analysis of the program can
   * tell (`program-effects.ts`).
   */
  readonly runs?: "closures" | "accessors" | "length conversion" | "accessors or length conversion";
}

/** It answers the same for the same operands whenever it is asked. */
const CONSTANT: RuntimeOperation = { reads: NO_MEMORY, writes: NO_MEMORY, creates: false, throws: false };
/** A question about the kind of a value, or its brand, which are given where the value is made. */
const ASKS_KIND: RuntimeOperation = { ...CONSTANT };
/** Its answer depends on what an object holds: its properties, its prototype, its internal slots. */
const READS_OBJECT: RuntimeOperation = { ...CONSTANT, reads: memoryOf("object state") };
const CREATES: RuntimeOperation = { ...CONSTANT, creates: true };
/**
 * It only answers an object of the realm. But the realm builds what the program names (`native-realm-requirements.ts`),
 * also where nothing reads the answer: without the `Symbol` in `Array.prototype[Symbol.unscopables]` that property is
 * missing. So it stays, like what may throw.
 */
const NAMES_REALM_OBJECT: RuntimeOperation = { ...CONSTANT, throws: true };

/** Where properties are: an element of an array or of a typed array is one too. */
const PROPERTIES = memoryOf("object state", "vector elements", "vector length");
const FINDS_PROPERTY: RuntimeOperation = { ...CONSTANT, reads: PROPERTIES };
/** The getters of the realm throw for a receiver that is not theirs. */
const GETS_PROPERTY: RuntimeOperation = { ...FINDS_PROPERTY, throws: true, runs: "accessors" };
const DEFINES_PROPERTY: RuntimeOperation = { ...CONSTANT, reads: PROPERTIES, writes: PROPERTIES, throws: true };
const DEFINES_ANY_PROPERTY: RuntimeOperation = { ...DEFINES_PROPERTY, runs: "length conversion" };
/** The key is an index, or the value is no object, so no length is converted. */
const SETS_PROPERTY: RuntimeOperation = { ...DEFINES_PROPERTY, runs: "accessors" };
const SETS_ANY_PROPERTY: RuntimeOperation = { ...DEFINES_PROPERTY, runs: "accessors or length conversion" };

const READS_FRAME: RuntimeOperation = { ...CONSTANT, reads: memoryOf("call frame") };
const LEAVES_FRAME: RuntimeOperation = { ...READS_FRAME, writes: memoryOf("call frame") };
/** A function of the realm may be the callee: it works on the properties of what it gets. */
const FRAME_AND_PROPERTIES = memoryOf("call frame", "object state", "vector elements", "vector length");
export const CALLS_CLOSURE: RuntimeOperation = {
  reads: FRAME_AND_PROPERTIES,
  writes: FRAME_AND_PROPERTIES,
  creates: true,
  throws: true,
  runs: "closures",
};

export const RUNTIME_OPERATIONS: Readonly<Record<string, RuntimeOperation>> = {
  "js.object.is-ordinary-carrier": ASKS_KIND,
  "js.object.has-brand": ASKS_KIND,
  "js.object.has-source-closure-layout": ASKS_KIND,
  "js.object.is-constructor": ASKS_KIND,
  "js.object.is-symbol": ASKS_KIND,
  "js.object.is-bigint": ASKS_KIND,
  "js.object.same-value": CONSTANT,
  // The name a built-in function was made with, not its property `name`.
  "js.object.built-in-name": CONSTANT,
  // Strings never change, and one that is still being filled (`string-buffer-put`) is not read before it is done.
  "js.object.string-char-code-at": CONSTANT,
  "js.object.text-of-unit": CONSTANT,
  "js.object.string-is-flat": CONSTANT,
  "js.object.string-flatten": CONSTANT,
  "js.object.flat-string-unit": CONSTANT,
  "js.object.string-index-of": CONSTANT,
  "js.object.string-index-of-unit": CONSTANT,
  "js.object.string-last-index-of": CONSTANT,
  "js.object.string-primitive-index": CONSTANT,
  "js.object.string-starts-with": CONSTANT,
  "js.object.string-ends-with": CONSTANT,
  "js.object.string-substring": CONSTANT,
  // (#9401) An object becomes a value of the proxy kind where its prototype becomes a proxy.
  "js.object.is-proxy": READS_OBJECT,
  "js.object.collection-after": READS_OBJECT,
  "js.object.collection-entry": READS_OBJECT,
  "js.object.collection-find": READS_OBJECT,
  "js.object.collection-next": READS_OBJECT,
  "js.object.date-time": READS_OBJECT,
  "js.object.get-prototype-of": READS_OBJECT,
  "js.object.inherits": READS_OBJECT,
  "js.object.function-inherits": READS_OBJECT,
  "js.object.closes-cycle": READS_OBJECT,
  "js.object.create-default": CREATES,
  "js.object.create-null": CREATES,
  "js.object.create-with-prototype": CREATES,
  "js.object.create-type-error": CREATES,
  "js.object.create-range-error": CREATES,
  "js.object.create-raised-error": CREATES,
  // A RangeError for what is no array length.
  "js.object.create-array": { ...CREATES, throws: true },
  ...perArrayLiteral(() => CREATES),
  "js.object.create-wrapper": CREATES,
  "js.object.intrinsic": NAMES_REALM_OBJECT,
  "js.object.well-known-symbol": NAMES_REALM_OBJECT,
  [IR_ASYNC_NUMBER_TO_STRING_FN]: CONSTANT,
  [FMOD_FN]: CONSTANT,
  [FMOD_EARLY_MAGNITUDE_FN]: CONSTANT,
  "js.object.bigint-to-string": CONSTANT,
  "js.object.bigint-from-string": CONSTANT,
  "js.object.bigint-from-number": CONSTANT,
  "js.object.bigint-compare": CONSTANT,
  "js.object.bigint-compare-number": CONSTANT,
  "js.object.bigint-arithmetic": { ...CONSTANT, throws: true },
  "js.object.error-to-string": CONSTANT,
  "js.object.has": FINDS_PROPERTY,
  "js.object.has-index": FINDS_PROPERTY,
  "js.object.has-own": FINDS_PROPERTY,
  "js.object.has-source-text": FINDS_PROPERTY,
  "js.object.iterates-by-indices": FINDS_PROPERTY,
  "js.object.keeps-array-iterator": FINDS_PROPERTY,
  "js.object.source-text": FINDS_PROPERTY,
  "js.object.unheld": FINDS_PROPERTY,
  "js.object.key-path-unresolved": FINDS_PROPERTY,
  "js.object.try-element-field-read": FINDS_PROPERTY,
  "js.object.try-read-own-data": FINDS_PROPERTY,
  "js.object.try-read-fixed-data": FINDS_PROPERTY,
  "js.object.try-read-array-test": FINDS_PROPERTY,
  "js.object.try-read-collection-method": FINDS_PROPERTY,
  "js.object.try-read-symbol-method": FINDS_PROPERTY,
  "js.object.try-read-string-prototype-data": FINDS_PROPERTY,
  "js.object.try-read-function-prototype-data": FINDS_PROPERTY,
  "js.object.wrapper-data": { ...FINDS_PROPERTY, throws: true },
  "js.object.get": GETS_PROPERTY,
  "js.object.get-index": GETS_PROPERTY,
  "js.object.set": SETS_ANY_PROPERTY,
  "js.object.set-index": SETS_PROPERTY,
  "js.object.set-primitive": SETS_PROPERTY,
  "js.object.define-data": DEFINES_ANY_PROPERTY,
  "js.object.create-index": DEFINES_PROPERTY,
  "js.object.init-function": DEFINES_PROPERTY,
  "js.object.init-source-function": DEFINES_PROPERTY,
  "js.object.try-write-own-data": DEFINES_PROPERTY,
  "js.object.try-array-push-one": DEFINES_PROPERTY,
};

const CLOSURE_OPERATIONS: Readonly<Partial<Record<ClosureInvocationKind, RuntimeOperation>>> = {
  method: CALLS_CLOSURE,
  "apply-vector": CALLS_CLOSURE,
  "apply-arguments": CALLS_CLOSURE,
  "argument-list": CALLS_CLOSURE,
  vector: CREATES,
  // The arguments of a call never change, but the same operation reads the records of the realm, whose elements
  // `js.object.promise-record-set` replaces: the async context (`dynamic-async-context.ts`), a generator's queue.
  argument: READS_OBJECT,
  "argument-count": CONSTANT,
  // What the caller left for this function, which the next call replaces.
  receiver: READS_FRAME,
  "argument-extra": READS_FRAME,
  "extras-vector": READS_FRAME,
  // It takes the count and the extra arguments, so that no later callee reads them: what reads those comes before it.
  "arguments-length": LEAVES_FRAME,
  "take-new-target": LEAVES_FRAME,
  "publish-argc": LEAVES_FRAME,
  "publish-extras": LEAVES_FRAME,
  "publish-construct": LEAVES_FRAME,
};

export function runtimeOperation(instr: IrInstr): RuntimeOperation | undefined {
  const symbol = calledIntrinsic(instr);
  if (symbol === undefined) return undefined;
  if (Object.hasOwn(RUNTIME_OPERATIONS, symbol)) return RUNTIME_OPERATIONS[symbol];
  const invocation = closureInvocationKind(symbol);
  return invocation && CLOSURE_OPERATIONS[invocation];
}

/** An operation of the runtime that runs no code of the program, so it is known without asking what a function does. */
export function closedOperation(instr: IrInstr): RuntimeOperation | undefined {
  const operation = runtimeOperation(instr);
  return operation?.runs ? undefined : operation;
}

/** Whether it only asks for the kind of a value, or its brand. */
export function asksKind(instr: IrInstr): boolean {
  return runtimeOperation(instr) === ASKS_KIND || (instr.kind === "intrinsic" && KIND_QUESTIONS.has(instr.id));
}
