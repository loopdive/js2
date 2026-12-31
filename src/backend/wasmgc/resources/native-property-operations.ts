// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The source-object rows (`native-source-objects.ts`) of the five operations on a property (get, has, set, create,
 * delete), once by its key and (#8552) once by an array index, over `index-operation-bodies.ts`. A row of an index
 * calls the function of the operation by key: that contract's own function where the program calls it too, else a
 * helper of the index row.
 */
import { buildBuiltinFunctionGet } from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import { builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { buildIndexOperationDefinition } from "../../../runtime/wasmgc/values/index-operation-bodies.js";
import {
  buildSourceObjectHasDefinition,
  buildSourceObjectSetDefinition,
} from "../../../runtime/wasmgc/values/source-object-bodies.js";
import { INDEX_OPERATIONS, type IndexOperation } from "../../../shared/contracts/index-operations.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { denseArrayOperations } from "./native-dense-arrays.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import { nativeDescriptorStringWrapperType } from "./native-object-descriptors.js";
import { elementKeyOf } from "./native-realm-buffers.js";
import type { NativeSourceObjectRow as Row } from "./native-source-objects.js";

const EXT: ValType = { kind: "externref" };
const I32: ValType = { kind: "i32" };
const F64: ValType = { kind: "f64" };

const BY_KEY = {
  get: {
    signature: { params: [EXT, EXT, EXT], results: [EXT] },
    body: ({ kernel, buffers }, tx) =>
      buildBuiltinFunctionGet({ ...nativeBuiltinFunctionOperands(tx, kernel), ...elementKeyOf(buffers) }, "value"),
  },
  has: {
    signature: { params: [EXT, EXT], results: [I32] },
    body: ({ kernel }) => buildSourceObjectHasDefinition({ has: kernel.functions.has.handle }),
  },
  set: {
    signature: { params: [EXT, EXT, EXT, EXT], results: [I32] },
    body: ({ kernel, arrays, descriptors }, tx) =>
      buildSourceObjectSetDefinition(
        nativeBuiltinFunctionOperands(tx, kernel),
        arrays?.define.handle,
        nativeDescriptorStringWrapperType(tx, descriptors),
      ),
  },
  create: { binds: ({ descriptors }) => descriptors.defineData },
  delete: { binds: ({ kernel, buffers }) => buffers?.typedArrays?.delete ?? kernel.functions.deleteOwn },
} as const satisfies Record<IndexOperation, Row>;

const signature = (params: ValType[], results: ValType[]) => ({ params, results });
const INDEX_SIGNATURES = {
  get: signature([EXT, F64], [EXT]),
  has: signature([EXT, F64], [I32]),
  set: signature([EXT, F64, EXT], [I32]),
  create: signature([EXT, F64, EXT], []),
  delete: signature([EXT, F64], [I32]),
} satisfies Record<IndexOperation, unknown>;

function byIndex(operation: IndexOperation): Row {
  const by = BY_KEY[operation];
  const servedAs = INDEX_OPERATIONS[operation].general;
  return {
    signature: INDEX_SIGNATURES[operation],
    ...("body" in by && { own: [{ ...by, name: `${operation}-by-key`, servedAs }] }),
    body: (dependencies, tx, _helpers, [helper]) =>
      buildIndexOperationDefinition(operation, {
        undefinedValue: builtinUndefined(nativeBuiltinFunctionOperands(tx, dependencies.kernel)),
        numberKey: dependencies.indexKeys!.numberKey!.handle,
        general: "binds" in by ? by.binds(dependencies).handle : helper!,
        ...(dependencies.arrays && { arrays: denseArrayOperations(dependencies.arrays.dense) }),
      }),
  };
}

type Contract = (typeof INDEX_OPERATIONS)[IndexOperation]["contract" | "general"];
export const PROPERTY_OPERATION_ROWS = Object.fromEntries(
  (Object.keys(INDEX_OPERATIONS) as IndexOperation[]).flatMap((operation): [string, Row][] => [
    [INDEX_OPERATIONS[operation].general, BY_KEY[operation]],
    [INDEX_OPERATIONS[operation].contract, byIndex(operation)],
  ]),
) as Record<Contract, Row>;
