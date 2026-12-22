// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) The realm's DisposableStacks: the carrier, a subtype of the ordinary object with the private slots of
 * `realm-disposable-bodies.ts`; the `disposed` getter, the algorithm its kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`); and the rows of the storage contracts
 * ({@link DISPOSABLE_STORAGE_ROWS}).
 */
import { REALM_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  builtinFailure,
  type BuiltinFunctionBodyOperands,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  DISPOSABLE_FIELD,
  buildDisposableCreate,
  buildDisposableField,
  buildDisposablePush,
  buildDisposableTake,
  buildDisposedGetter,
  type DisposableOperands,
} from "../../../runtime/wasmgc/values/realm-disposable-bodies.js";
import { DISPOSABLE_STACK_PROTOTYPE, DISPOSED_GETTER_ID } from "../../../shared/contracts/disposable-stacks.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

const PROTOTYPE_ID = `%${DISPOSABLE_STACK_PROTOTYPE}%`;
/** Whether a realm with the intrinsics `intrinsics` holds DisposableStacks. */
export const holdsDisposableStacks = (intrinsics: readonly string[]): boolean =>
  intrinsics.includes(DISPOSED_GETTER_ID);

/** The stack carrier over the extensible ordinary `object`, and the `disposed` getter, where the realm holds stacks. */
export function reserveNativeRealmDisposables(
  tx: PhysicalModuleReservations,
  key: string,
  object: TypeReservation,
  intrinsics: readonly string[],
) {
  if (!holdsDisposableStacks(intrinsics)) return undefined;
  const shape = object.object;
  if (shape.kind !== "struct" || shape.final !== false || shape.fields.length !== DISPOSABLE_FIELD.disposed)
    throw new Error("native realm disposables: the ordinary carrier is not extensible");
  const carrier = tx.reserveType(key, {
    kind: "struct",
    name: "$RealmDisposableStack",
    final: true,
    superTypeIdx: object.typeIndex,
    fields: [
      ...shape.fields,
      { name: "[[DisposableState]]", type: I32, mutable: true },
      { name: "[[DisposeCapability]]", type: EXT, mutable: true },
    ],
  });
  const disposed = tx.reserveFunction(`${key}:disposed`, "__realm_disposable_stack_disposed", {
    params: [EXT],
    results: [EXT],
  });
  return Object.freeze({
    carrier,
    algorithms: Object.freeze({ [DISPOSED_GETTER_ID]: disposed }),
    functions: Object.freeze([disposed]),
    fill(kernel: BuiltinFunctionBodyOperands, boxedBoolean: TypeReservation): void {
      const operands = { stackTypeIdx: tx.physicalIndex(carrier) };
      tx.fillFunction(disposed, buildDisposedGetter(operands, boxedBoolean.typeIndex, builtinFailure(kernel)));
    },
  });
}

/** What the storage rows read of the source objects' dependencies. */
export interface DisposableStorageDependencies {
  /** Where the realm holds DisposableStacks: their carrier. */
  readonly disposables?: TypeReservation;
  readonly layouts: NativeObjectLayoutReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

function storageOperands(
  { disposables }: DisposableStorageDependencies,
  tx: PhysicalModuleReservations,
): DisposableOperands {
  if (!disposables) throw new Error("native realm disposables: missing stack storage");
  return { stackTypeIdx: tx.physicalIndex(disposables) };
}

const fieldRow = (field: keyof typeof DISPOSABLE_FIELD, result: typeof EXT | typeof I32) => ({
  signature: { params: [EXT], results: [result] },
  body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) =>
    buildDisposableField(storageOperands(dependencies, tx), field),
});

/** The rows of `js.object.create-disposable-stack` and `js.object.disposable-stack-*` (`realm-disposable-bodies.ts`). */
export const DISPOSABLE_STORAGE_ROWS = {
  "js.object.create-disposable-stack": {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) => {
      const { objects, initializer } = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      const prototype = objects.find(({ id }) => id === PROTOTYPE_ID);
      if (!prototype) throw new Error(`native realm disposables: ${PROTOTYPE_ID} is not held`);
      return buildDisposableCreate({
        ...storageOperands(dependencies, tx),
        objectTypeIdx: dependencies.layouts.object.typeIndex,
        mapTypeIdx: dependencies.layouts.propMap.typeIndex,
        initializer,
        prototype: prototype.global,
        brand: REALM_BRAND.disposableStack,
      });
    },
  },
  "js.object.disposable-stack-disposed": fieldRow("disposed", I32),
  "js.object.disposable-stack-resources": fieldRow("resources", EXT),
  "js.object.disposable-stack-push": {
    signature: { params: [EXT, EXT], results: [] },
    body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) =>
      buildDisposablePush(storageOperands(dependencies, tx)),
  },
  "js.object.disposable-stack-take": {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) =>
      buildDisposableTake(storageOperands(dependencies, tx)),
  },
} as const;
