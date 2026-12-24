// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A realm row of `native-source-objects.ts` whose algorithm is a library function the compiler compiles itself
 * (`src/stdlib/`), with the functions it calls as the row's own helpers.
 */
import type { NativeStringLayout } from "../../../runtime/wasmgc/values/string-layouts.js";
import {
  I32,
  INT32,
  TEXT_BUFFER,
  type LibraryCallee,
  type LibraryEntry,
  type LibraryFunction,
  type LibrarySignature,
  type LibraryType,
} from "../../../stdlib/library-function.js";
import type { TextOperation } from "../../../stdlib/text.js";
import type { FuncHandle, ValType } from "../../../wasm/model/instructions.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import type {
  NativeSourceObjectDependencies,
  NativeSourceObjectOwnHelper,
  NativeSourceObjectRow,
} from "./native-source-objects.js";

/**
 * Compiles a library function; `calleeHandle` answers a callee by name, `textBuffer` the type of the arrays the module's
 * strings hold. The frontend's, so the realm's owner passes it.
 */
export type LowerLibraryFunction = (
  fn: LibraryFunction,
  calleeHandle: (name: string) => FuncHandle,
  textBuffer: () => number,
) => NeutralFunction;

/** The layout of the module's strings. */
export const stringsOf = (
  { kernel }: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
): NativeStringLayout => nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;

const signatureOf =
  (fn: LibrarySignature) => (dependencies: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) => {
    const physical = (type: LibraryType): ValType => {
      if (type.kind === INT32.kind) return I32;
      return type.kind === TEXT_BUFFER.kind
        ? { kind: "ref", typeIdx: stringsOf(dependencies, tx).nativeStrDataTypeIdx }
        : type;
    };
    return { params: fn.params.map(physical), results: fn.result === null ? [] : [physical(fn.result)] };
  };

/** What each operation does with its operands on the stack. */
const TEXT_OPERATIONS: Readonly<Record<TextOperation["operation"], (layout: NativeStringLayout) => NeutralInstr[]>> = {
  new: ({ nativeStrDataTypeIdx }) => [{ op: "sequence.new_default", type: nativeStrDataTypeIdx }],
  get: ({ nativeStrDataTypeIdx }) => [{ op: "sequence.get_unsigned", type: nativeStrDataTypeIdx }],
  set: ({ nativeStrDataTypeIdx }) => [{ op: "sequence.set", type: nativeStrDataTypeIdx }],
  copy: ({ nativeStrDataTypeIdx: type }) => [{ op: "sequence.copy", to: type, from: type }],
  of: ({ nativeStrTypeIdx }) => [{ op: "record.new", type: nativeStrTypeIdx }, { op: "value.from_object" }],
};

const isOperation = (callee: LibraryCallee): callee is TextOperation => "operation" in callee;
const calledFunctions = ({ callees }: LibraryFunction): readonly LibraryFunction[] =>
  callees.filter((callee): callee is LibraryFunction => !isOperation(callee));

/** The body of `fn`, whose called functions are reserved as `own`, with the operations it calls in place. */
const bodyOf =
  (fn: LibraryFunction) =>
  (
    dependencies: NativeSourceObjectDependencies,
    tx: PhysicalModuleReservations,
    own: readonly FuncHandle[],
    lower: LowerLibraryFunction,
  ): NeutralFunction => {
    const operations = new Map<FuncHandle, NeutralInstr[]>();
    const calleeHandle = (called: string): FuncHandle => {
      const operation = fn.callees.find(
        (callee): callee is TextOperation => callee.name === called && isOperation(callee),
      );
      if (operation === undefined) {
        const handle = own[calledFunctions(fn).findIndex((callee) => callee.name === called)];
        if (handle === undefined) throw new Error(`library function ${fn.name} does not list its callee ${called}`);
        return handle;
      }
      // No function has a negative handle.
      const handle = -1 - fn.callees.indexOf(operation);
      operations.set(handle, TEXT_OPERATIONS[operation.operation](stringsOf(dependencies, tx)));
      return handle;
    };
    const { locals, body } = lower(fn, calleeHandle, () => stringsOf(dependencies, tx).nativeStrDataTypeIdx);
    const inPlace = (instrs: readonly NeutralInstr[]): NeutralInstr[] =>
      instrs.flatMap(
        (instr) => (instr.op === "call" && operations.get(instr.funcIdx)) || rewriteChildren(instr, inPlace),
      );
    return { locals, body: operations.size === 0 ? body : inPlace(body) };
  };

const helpers = new Map<LibraryFunction, NativeSourceObjectOwnHelper>();

/** The one helper of a library function: a realm reserves a helper once, however many rows and helpers call it. */
export function libraryHelper(fn: LibraryFunction): NativeSourceObjectOwnHelper {
  let helper = helpers.get(fn);
  if (!helper) {
    helper = {
      name: fn.name,
      signature: signatureOf(fn),
      needs: calledFunctions(fn).map(libraryHelper),
      body: bodyOf(fn),
    };
    helpers.set(fn, helper);
  }
  return helper;
}

export const libraryRow = (fn: LibraryEntry): NativeSourceObjectRow => ({
  signature: { params: fn.params, results: [fn.result] },
  own: calledFunctions(fn).map(libraryHelper),
  body: (dependencies, tx, _helpers, own, lower) => bodyOf(fn)(dependencies, tx, own, lower),
});
