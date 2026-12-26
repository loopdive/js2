// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the runtime operations do that run no user code. An operation that is not here counts as code the IR does not
 * see. Each entry holds for every value its contract admits (`ordinary-object-callables.ts`): `ordinary` objects and
 * function objects, never a proxy, whose traps the callers dispatch first.
 *
 * `js.object.intrinsic` and `js.object.well-known-symbol` are left out on purpose. They only answer an object of the
 * realm, but the realm builds what the program names (`native-realm-requirements.ts`), also where nothing reads the
 * answer: without the `Symbol` in `Array.prototype[Symbol.unscopables]` that property is missing.
 */
import { KIND_QUESTIONS } from "../core/intrinsics.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { IrInstr } from "../core/nodes.js";
import { memoryOf, NO_MEMORY, type IrMemory } from "./memory-kinds.js";

export interface RuntimeOperation {
  readonly reads: IrMemory;
  readonly creates: boolean;
  readonly throws: boolean;
}

/** It answers the same for the same operands whenever it is asked. */
const CONSTANT: RuntimeOperation = { reads: NO_MEMORY, creates: false, throws: false };
/** A question about the kind of a value, or its brand, which are given where the value is made. */
const ASKS_KIND: RuntimeOperation = { ...CONSTANT };
/** Its answer depends on what an object holds: its properties, its prototype, its internal slots. */
const READS_OBJECT: RuntimeOperation = { ...CONSTANT, reads: memoryOf("object state") };
const CREATES: RuntimeOperation = { ...CONSTANT, creates: true };

export const RUNTIME_OPERATIONS: Readonly<Record<string, RuntimeOperation>> = {
  "js.object.is-ordinary-carrier": ASKS_KIND,
  "js.object.has-brand": ASKS_KIND,
  "js.object.has-source-closure-layout": ASKS_KIND,
  "js.object.is-constructor": ASKS_KIND,
  "js.object.is-symbol": ASKS_KIND,
  "js.object.same-value": CONSTANT,
  // Strings never change, and one that is still being filled (`string-buffer-put`) is not read before it is done.
  "js.object.string-char-code-at": CONSTANT,
  "js.object.string-is-flat": CONSTANT,
  "js.object.string-flatten": CONSTANT,
  "js.object.flat-string-unit": CONSTANT,
  "js.object.string-index-of": CONSTANT,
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
  // A RangeError for what is no array length.
  "js.object.create-array": { ...CREATES, throws: true },
  // The receiver the caller left for this function, which the next call replaces.
  "js.closure.receiver": { ...CONSTANT, reads: "any" },
};

export function runtimeOperation(instr: IrInstr): RuntimeOperation | undefined {
  return RUNTIME_OPERATIONS[calledIntrinsic(instr) ?? ""];
}

/** Whether it only asks for the kind of a value, or its brand. */
export function asksKind(instr: IrInstr): boolean {
  return runtimeOperation(instr) === ASKS_KIND || (instr.kind === "intrinsic" && KIND_QUESTIONS.has(instr.id));
}
