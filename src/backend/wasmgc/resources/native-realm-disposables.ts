// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) The realm's DisposableStacks: the carrier, a subtype of the ordinary object with the private slots of
 * `realm-disposable-bodies.ts`, and the DisposeCapability Record; the `disposed` getter, the algorithm its kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`); and the rows of the storage contracts
 * ({@link DISPOSABLE_STORAGE_ROWS}).
 */
import { REALM_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  builtinFailure,
  type BuiltinFunctionBodyOperands,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  type DISPOSABLE_SLOT,
  buildCapabilityPush,
  buildCapabilityResources,
  buildDisposableCreate,
  buildDisposableSlot,
  buildDisposableTake,
  buildDisposedGetter,
  type DisposableOperands,
} from "../../../runtime/wasmgc/values/realm-disposable-bodies.js";
import { DISPOSABLE_STACK_PROTOTYPE, DISPOSED_GETTER_ID } from "../../../shared/contracts/disposable-stacks.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import { firstSlot, reserveSlotCarrier } from "./native-slot-carriers.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

const PROTOTYPE_ID = `%${DISPOSABLE_STACK_PROTOTYPE}%`;
/** Whether a realm with the intrinsics `intrinsics` holds DisposableStacks. */
export const holdsDisposableStacks = (intrinsics: readonly string[]): boolean =>
  intrinsics.includes(DISPOSED_GETTER_ID);

interface DisposableTypes {
  readonly carrier: TypeReservation;
  readonly capability: TypeReservation;
}
const operandsOf = (
  tx: PhysicalModuleReservations,
  { carrier, capability }: DisposableTypes,
  object: TypeReservation,
): DisposableOperands => ({
  stackTypeIdx: tx.physicalIndex(carrier),
  firstSlot: firstSlot(object),
  capabilityTypeIdx: tx.physicalIndex(capability),
});

/** The stack carrier over the extensible ordinary `object`, and the `disposed` getter, where the realm holds stacks. */
export function reserveNativeRealmDisposables(
  tx: PhysicalModuleReservations,
  key: string,
  object: TypeReservation,
  intrinsics: readonly string[],
) {
  if (!holdsDisposableStacks(intrinsics)) return undefined;
  const types = {
    carrier: reserveSlotCarrier(tx, key, "$RealmDisposableStack", object, [
      { name: "[[DisposableState]]", type: I32, mutable: true },
      { name: "[[DisposeCapability]]", type: EXT, mutable: false },
    ]),
    capability: tx.reserveType(`${key}:capability`, {
      kind: "struct",
      name: "$DisposeCapability",
      fields: [{ name: "[[DisposableResourceStack]]", type: EXT, mutable: true }],
    }),
  };
  const disposed = tx.reserveFunction(`${key}:disposed`, "__realm_disposable_stack_disposed", {
    params: [EXT],
    results: [EXT],
  });
  return Object.freeze({
    ...types,
    algorithms: Object.freeze({ [DISPOSED_GETTER_ID]: disposed }),
    functions: Object.freeze([disposed]),
    fill(kernel: BuiltinFunctionBodyOperands, boxedBoolean: TypeReservation): void {
      const operands = operandsOf(tx, types, object);
      tx.fillFunction(disposed, buildDisposedGetter(operands, boxedBoolean.typeIndex, builtinFailure(kernel)));
    },
  });
}

/** What the storage rows read of the source objects' dependencies. */
export interface DisposableStorageDependencies {
  /** Where the realm holds DisposableStacks: their types. */
  readonly disposables?: DisposableTypes;
  readonly layouts: NativeObjectLayoutReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

function storageOperands(
  { disposables, layouts }: DisposableStorageDependencies,
  tx: PhysicalModuleReservations,
): DisposableOperands {
  if (!disposables) throw new Error("native realm disposables: missing stack storage");
  return operandsOf(tx, disposables, layouts.object);
}

const slotRow = (slot: keyof typeof DISPOSABLE_SLOT, result: typeof EXT | typeof I32) => ({
  signature: { params: [EXT], results: [result] },
  body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) =>
    buildDisposableSlot(storageOperands(dependencies, tx), slot),
});

/** The rows of the stacks' and their capabilities' contracts (`realm-disposable-bodies.ts`). */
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
  "js.object.disposable-stack-disposed": slotRow("disposed", I32),
  "js.object.disposable-stack-capability": slotRow("capability", EXT),
  "js.object.disposable-stack-take": {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) =>
      buildDisposableTake(storageOperands(dependencies, tx)),
  },
  "js.object.dispose-capability-resources": {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCapabilityResources(storageOperands(dependencies, tx)),
  },
  "js.object.dispose-capability-push": {
    signature: { params: [EXT, EXT], results: [] },
    body: (dependencies: DisposableStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCapabilityPush(storageOperands(dependencies, tx)),
  },
} as const;
