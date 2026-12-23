// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The rows of the realm's contracts that create an ordinary object with a [[Prototype]] and that link one
 * ({@link OBJECT_CREATION_ROWS}, bodies in `source-object-bodies.ts`), and the operands those bodies share.
 */
import {
  buildSourceObjectCreateDefinition,
  buildSourceObjectCreateWithFunctionPrototypeDefinition,
  buildSourceObjectCreateWithPrototypeDefinition,
  buildSourceObjectSetPrototypeLinkDefinition,
  type SourceObjectCreateOperands,
} from "../../../runtime/wasmgc/values/source-object-bodies.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import type { NativeObjectStorageReservations } from "./native-object-storage.js";

const EXTERNREF = { kind: "externref" } as const;

/** What the creation rows read of the source objects' dependencies. */
export interface ObjectCreationDependencies {
  readonly layouts: NativeObjectLayoutReservations;
  readonly storage: NativeObjectStorageReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

export function createOperands({ layouts, storage, kernel }: ObjectCreationDependencies): SourceObjectCreateOperands {
  return {
    objectTypeIdx: layouts.object.typeIndex,
    objectPrototype: kernel.functions.objectPrototype.handle,
    createWithPrototype: storage.createWithPrototype.handle,
  };
}

export const OBJECT_CREATION_ROWS = {
  "js.object.create-default": {
    signature: { params: [], results: [EXTERNREF] },
    body: (dependencies: ObjectCreationDependencies) => buildSourceObjectCreateDefinition(createOperands(dependencies)),
  },
  "js.object.create-with-prototype": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: (dependencies: ObjectCreationDependencies) =>
      buildSourceObjectCreateWithPrototypeDefinition(createOperands(dependencies)),
  },
  "js.object.create-with-function-prototype": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: (dependencies: ObjectCreationDependencies, tx: PhysicalModuleReservations) => {
      const { mapTypeIdx, functionPrototypeLink } = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      if (functionPrototypeLink === undefined) throw new Error("native realm objects: missing function prototype link");
      return buildSourceObjectCreateWithFunctionPrototypeDefinition(
        { ...createOperands(dependencies), mapTypeIdx },
        functionPrototypeLink,
      );
    },
  },
  "js.object.set-prototype-link": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [] },
    body: (dependencies: ObjectCreationDependencies) =>
      buildSourceObjectSetPrototypeLinkDefinition(createOperands(dependencies)),
  },
} as const;
