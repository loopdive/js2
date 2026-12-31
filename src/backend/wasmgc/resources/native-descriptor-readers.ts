// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  buildOrdinaryDataGroup,
  buildOrdinaryFourCopies,
  buildOrdinaryOwnDataAccess,
  OWN_DATA_MISS,
} from "../../../runtime/wasmgc/values/ordinary-data-groups.js";
import { keepHashOfKey } from "../../../runtime/wasmgc/values/ordinary-set-absent-chain.js";
import { buildClosurePrototypeDataRead } from "../../../runtime/wasmgc/values/hinted-data-get.js";
import { buildDataPropertyRead } from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import {
  buildCollectionMethodRead,
  buildStringPrototypeDataRead,
} from "../../../runtime/wasmgc/values/prototype-method-read.js";
import { buildArrayOwnKeyTest } from "../../../runtime/wasmgc/values/array-own-key-test.js";
import { buildSymbolMethodRead } from "../../../runtime/wasmgc/values/symbol-method-read.js";
import { buildCursorSliceAdvance } from "../../../runtime/wasmgc/values/cursor-slice-advance.js";
import { nativeBuiltinFunctionOperands, nativeBuiltinFunctionSingletonBinding } from "./native-builtin-functions.js";
import { realmMethodId } from "../../../runtime/contracts/native-realm-catalog.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type {
  NativeSourceObjectDependencies,
  NativeSourceObjectOperation,
  NativeSourceObjectRow,
} from "./native-source-objects.js";
import { DESCRIPTOR_RECORD_LITERALS } from "../../../runtime/wasmgc/values/descriptor-record-bodies.js";
import {
  buildDefineElementDataDefinition,
  buildDescriptorDefineDefinition,
  buildReflectArrayLength,
  buildDescriptorsDefineDefinition,
  buildDescriptorFieldsDefinition,
  type ObjectStaticOperands,
} from "../../../runtime/wasmgc/values/object-static-bodies.js";

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

/** The defines of `Object`'s statics and of class elements. Most share the realm's ToPropertyDescriptor helper. */
export function descriptorReaders(
  objectStaticOperands: (
    dependencies: NativeSourceObjectDependencies,
    tx: PhysicalModuleReservations,
  ) => ObjectStaticOperands,
): Record<
  | "js.object.reflect-array-length"
  | "js.object.descriptor-define"
  | "js.object.define-element-data"
  | "js.object.descriptors-define"
  | "js.object.descriptor-fields",
  NativeSourceObjectRow
> {
  return {
    "js.object.reflect-array-length": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [I32] },
      readsDescriptors: true,
      literals: DESCRIPTOR_RECORD_LITERALS,
      body: ({ arrays }, _tx, helpers) =>
        arrays
          ? buildReflectArrayLength(helpers!.toPropertyDescriptor, arrays.define.handle)
          : { locals: [], body: [{ op: "unreachable" }] },
    },
    "js.object.descriptor-define": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [] },
      readsDescriptors: true,
      literals: DESCRIPTOR_RECORD_LITERALS,
      body: (dependencies, tx, helpers) =>
        buildDescriptorDefineDefinition(objectStaticOperands(dependencies, tx), helpers!.toPropertyDescriptor),
    },
    "js.object.define-element-data": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, F64], results: [] },
      body: (dependencies, tx) => buildDefineElementDataDefinition(objectStaticOperands(dependencies, tx)),
    },
    "js.object.descriptors-define": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [] },
      readsDescriptors: true,
      literals: DESCRIPTOR_RECORD_LITERALS,
      body: (dependencies, tx, helpers) =>
        buildDescriptorsDefineDefinition(
          { ...nativeBuiltinFunctionOperands(tx, dependencies.kernel), ...objectStaticOperands(dependencies, tx) },
          helpers!.toPropertyDescriptor,
        ),
    },
    "js.object.descriptor-fields": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [] },
      readsDescriptors: true,
      literals: DESCRIPTOR_RECORD_LITERALS,
      body: (dependencies, tx, helpers) =>
        buildDescriptorFieldsDefinition(
          objectStaticOperands(dependencies, tx),
          helpers!.toPropertyDescriptor,
          dependencies.descriptors.defineData.handle,
        ),
    },
  };
}

/** The method the realm's String prototype holds under a name, where a read of it can run no code. */
const STRING_PROTOTYPE_DATA: NativeSourceObjectOperation = {
  signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
  body: ({ kernel, flatten }, tx) => {
    const operands = nativeBuiltinFunctionOperands(tx, kernel);
    const prototype = operands.objects.find(({ id }) => id === "%String.prototype%");
    return prototype
      ? buildStringPrototypeDataRead(operands, flatten.stringPack.layout.anyStrTypeIdx, prototype.global)
      : { locals: [], body: [{ op: "value.null" }] };
  },
};

type LiteralKey = (
  tx: PhysicalModuleReservations,
  dependencies: NativeSourceObjectDependencies,
) => (text: string) => NeutralInstr[];

/** The access of a computed key the receiver itself holds; the names the realm left out go through the whole one. */
const ownDataAccess =
  (literalKey: LiteralKey, access: keyof typeof OWN_DATA_MISS): NativeSourceObjectOperation["body"] =>
  (dependencies, tx) => {
    const { kernel, unheld, flatten } = dependencies;
    if (!unheld) return { locals: [], body: [OWN_DATA_MISS[access]] };
    const literal = literalKey(tx, dependencies);
    const excluded = new Map<number, (readonly NeutralInstr[])[]>();
    for (const name of unheld.error) {
      const keys = excluded.get(name.length) ?? [];
      keys.push(literal(name));
      excluded.set(name.length, keys);
    }
    return buildOrdinaryOwnDataAccess(
      nativeBuiltinFunctionOperands(tx, kernel),
      flatten.stringPack.layout.anyStrTypeIdx,
      excluded,
      access,
    );
  };

/** Guarded data-property operations, including the String method probe shared with cursor advancement. */
export function guardedDataRows(
  literalKey: LiteralKey,
  substring: NativeSourceObjectOperation,
): Record<
  | "js.object.try-read-string-prototype-data"
  | "js.object.try-cursor-slice-advance"
  | "js.object.try-read-function-prototype-data"
  | "js.object.try-read-collection-method"
  | "js.object.try-read-symbol-method"
  | "js.object.keep-key-hash"
  | "js.object.try-array-has-own"
  | "js.object.try-read-own-data"
  | "js.object.data-property"
  | "js.object.try-read-fixed-data"
  | "js.object.try-write-own-data"
  | "js.object.try-copy-own-data"
  | "js.object.try-copy-four-own-data"
  | "js.object.try-replace-data-pair",
  NativeSourceObjectRow
> {
  return {
    "js.object.try-read-string-prototype-data": STRING_PROTOTYPE_DATA,
    "js.object.try-cursor-slice-advance": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      literals: ["slice"],
      own: [
        {
          name: "cursor-primitive-string-method",
          ...STRING_PROTOTYPE_DATA,
          servedAs: "js.object.try-read-string-prototype-data",
        },
        { name: "cursor-substring", ...substring, servedAs: "js.object.string-substring" },
      ],
      body: (dependencies, tx, _records, [probe, substring]) => {
        const { kernel, flatten } = dependencies;
        const id = realmMethodId("String.prototype", "slice");
        if (!kernel.entries.some((entry) => entry.id === id) || probe === undefined || substring === undefined)
          return { locals: [], body: [{ op: "value.null" }] };
        return buildCursorSliceAdvance(
          nativeBuiltinFunctionOperands(tx, kernel),
          flatten.stringPack.layout.anyStrTypeIdx,
          literalKey(tx, dependencies)("slice"),
          nativeBuiltinFunctionSingletonBinding(tx, kernel, id).getter.handle,
          probe,
          substring,
        );
      },
    },
    "js.object.try-read-function-prototype-data": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel }, tx) => buildClosurePrototypeDataRead(nativeBuiltinFunctionOperands(tx, kernel)),
    },
    "js.object.try-read-collection-method": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel, collections }, tx) =>
        collections
          ? buildCollectionMethodRead(nativeBuiltinFunctionOperands(tx, kernel), tx.physicalIndex(collections.carrier))
          : { locals: [], body: [{ op: "value.null" }] },
    },
    "js.object.try-read-symbol-method": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel }, tx) => buildSymbolMethodRead(nativeBuiltinFunctionOperands(tx, kernel)),
    },
    "js.object.keep-key-hash": {
      signature: { params: [EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel }, tx) => ({
        locals: [],
        body: [...keepHashOfKey(0, nativeBuiltinFunctionOperands(tx, kernel)), { op: "local.get", index: 0 }],
      }),
    },
    "js.object.try-array-has-own": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
      literals: ["length"],
      body: (deps, tx) =>
        buildArrayOwnKeyTest(
          nativeBuiltinFunctionOperands(tx, deps.kernel),
          deps.flatten.stringPack.layout,
          literalKey(tx, deps)("length"),
        ),
    },
    "js.object.data-property": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel }, tx) => buildDataPropertyRead(nativeBuiltinFunctionOperands(tx, kernel)),
    },
    "js.object.try-read-own-data": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ownDataAccess(literalKey, "read"),
    },
    "js.object.try-read-fixed-data": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ownDataAccess(literalKey, "fixed"),
    },
    "js.object.try-write-own-data": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [I32] },
      body: ownDataAccess(literalKey, "write"),
    },
    "js.object.try-copy-own-data": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel }, tx) => buildOrdinaryDataGroup(nativeBuiltinFunctionOperands(tx, kernel), "copy"),
    },
    "js.object.try-copy-four-own-data": {
      signature: {
        params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF],
        results: [I32],
      },
      body: ({ kernel }, tx) => buildOrdinaryFourCopies(nativeBuiltinFunctionOperands(tx, kernel)),
    },
    "js.object.try-replace-data-pair": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel }, tx) => buildOrdinaryDataGroup(nativeBuiltinFunctionOperands(tx, kernel), "replace"),
    },
  };
}
