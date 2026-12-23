// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectDependencies, NativeSourceObjectRow } from "./native-source-objects.js";
import { DESCRIPTOR_RECORD_LITERALS } from "../../../runtime/wasmgc/values/descriptor-record-bodies.js";
import {
  buildDescriptorDefineDefinition,
  buildReflectArrayLength,
  buildDescriptorsDefineDefinition,
  buildDescriptorFieldsDefinition,
  type ObjectStaticOperands,
} from "../../../runtime/wasmgc/values/object-static-bodies.js";

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** These adapters share the realm's ToPropertyDescriptor helper. */
export function descriptorReaders(
  objectStaticOperands: (
    dependencies: NativeSourceObjectDependencies,
    tx: PhysicalModuleReservations,
  ) => ObjectStaticOperands,
): Record<
  | "js.object.reflect-array-length"
  | "js.object.descriptor-define"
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
    "js.object.descriptors-define": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [] },
      readsDescriptors: true,
      literals: DESCRIPTOR_RECORD_LITERALS,
      body: (dependencies, tx, helpers) =>
        buildDescriptorsDefineDefinition(objectStaticOperands(dependencies, tx), helpers!.toPropertyDescriptor),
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
