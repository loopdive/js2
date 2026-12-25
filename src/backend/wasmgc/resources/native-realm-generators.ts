// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8038) The realm's generator objects (§27.5): the carrier, a subtype of the ordinary object with the private slots
 * of `realm-generator-bodies.ts`; the step type every generator frame's step has; `__realm_generator_create`, which a
 * generator function's factory calls with its suspended frame (`prepared-native-generator-frame.ts`); and the rows of
 * `js.object.generator-*` ({@link GENERATOR_STORAGE_ROWS}).
 */
import {
  ASYNC_GENERATOR_PROTOTYPE_ID,
  GENERATOR_PROTOTYPE_ID,
  REALM_BRAND,
} from "../../../runtime/contracts/native-realm-catalog.js";
import type { SuspensionMark } from "../../../shared/contracts/frame-auxiliaries.js";
import {
  buildAsyncGeneratorCreate,
  buildAsyncGeneratorRecord,
  buildGeneratorCreate,
  buildGeneratorDone,
  buildGeneratorMarked,
  buildGeneratorResume,
  type GeneratorOperands,
} from "../../../runtime/wasmgc/values/realm-generator-bodies.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import {
  heldPrototype,
  nativeBuiltinFunctionOperands,
  type NativeBuiltinFunctionReservations,
} from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import { typedArrayLinkOf, type NativeRealmBuffers } from "./native-realm-buffers.js";
import { proxyOperand, type ProxyDependencies } from "./native-realm-proxies.js";
import { firstSlot, reserveSlotCarrier } from "./native-slot-carriers.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const ANY = { kind: "anyref" } as const;

/** The carrier over the extensible ordinary `object`, the step type and the creation function. */
export function reserveNativeRealmGenerators(tx: PhysicalModuleReservations, key: string, object: TypeReservation) {
  const stepTypeIdx = tx.internFunctionType([ANY, I32, EXT], [EXT, I32], "$GeneratorStep");
  // Nullable, as no presentation widens a non-null reference to a type outside the realm's own.
  const step = { kind: "ref_null", typeIdx: stepTypeIdx } as const;
  const carrier = reserveSlotCarrier(tx, key, "$RealmGenerator", object, [
    { name: "[[GeneratorFrame]]", type: ANY, mutable: false },
    { name: "[[GeneratorStep]]", type: step, mutable: false },
    { name: "[[GeneratorDone]]", type: I32, mutable: true },
  ]);
  const create = tx.reserveFunction(`${key}:create`, "__realm_generator_create", {
    params: [EXT, ANY, step],
    results: [EXT],
  });
  return Object.freeze({
    carrier,
    create,
    stepTypeIdx,
    functions: Object.freeze([create]),
    fill(
      kernel: NativeBuiltinFunctionReservations,
      layouts: NativeObjectLayoutReservations,
      dependencies: ProxyDependencies & { readonly buffers?: NativeRealmBuffers },
    ): void {
      const { objects, initializer, match, text } = nativeBuiltinFunctionOperands(tx, kernel);
      tx.fillFunction(
        create,
        buildGeneratorCreate({
          ...operandsOf(tx, { carrier, stepTypeIdx }, layouts),
          objectTypeIdx: layouts.object.typeIndex,
          mapTypeIdx: layouts.propMap.typeIndex,
          ...proxyOperand(tx, dependencies),
          initializer,
          prototype: heldPrototype(objects, GENERATOR_PROTOTYPE_ID),
          brand: REALM_BRAND.generator,
          get: kernel.functions.get.handle,
          match,
          prototypeKey: text("prototype"),
          recordLink: (prototype) => typedArrayLinkOf(tx, dependencies.buffers, prototype),
        }),
      );
    },
  });
}
export type NativeRealmGenerators = ReturnType<typeof reserveNativeRealmGenerators>;

const operandsOf = (
  tx: PhysicalModuleReservations,
  { carrier, stepTypeIdx }: Pick<NativeRealmGenerators, "carrier" | "stepTypeIdx">,
  layouts: NativeObjectLayoutReservations,
): GeneratorOperands => ({
  generatorTypeIdx: tx.physicalIndex(carrier),
  firstSlot: firstSlot(layouts.object),
  stepTypeIdx,
});

/** What the storage rows read of the source objects' dependencies. */
export interface GeneratorStorageDependencies {
  /** Where the realm holds generator objects: their carrier and step type. */
  readonly generators?: Pick<NativeRealmGenerators, "carrier" | "stepTypeIdx">;
  readonly layouts: NativeObjectLayoutReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

function storageOperands(
  { generators, layouts }: GeneratorStorageDependencies,
  tx: PhysicalModuleReservations,
): GeneratorOperands {
  if (!generators) throw new Error("native realm generators: missing generator storage");
  return operandsOf(tx, generators, layouts);
}

/** The row asking whether a generator's last resume stopped at a suspension with `mark`. */
const markedRow = (mark: SuspensionMark) => ({
  signature: { params: [EXT], results: [I32] },
  body: (dependencies: GeneratorStorageDependencies, tx: PhysicalModuleReservations) =>
    buildGeneratorMarked(storageOperands(dependencies, tx), mark),
});

/** The rows of `js.object.generator-*` and (#8386) the async generator objects' (`realm-generator-bodies.ts`). */
export const GENERATOR_STORAGE_ROWS = {
  "js.object.generator-resume": {
    signature: { params: [EXT, EXT, I32], results: [EXT] },
    body: (dependencies: GeneratorStorageDependencies, tx: PhysicalModuleReservations) =>
      buildGeneratorResume(storageOperands(dependencies, tx)),
  },
  "js.object.generator-done": {
    signature: { params: [EXT], results: [I32] },
    body: (dependencies: GeneratorStorageDependencies, tx: PhysicalModuleReservations) =>
      buildGeneratorDone(storageOperands(dependencies, tx)),
  },
  "js.object.generator-delegated": markedRow("delegated"),
  "js.object.generator-awaited": markedRow("awaited"),
  "js.object.create-async-generator": {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: GeneratorStorageDependencies, tx: PhysicalModuleReservations) => {
      const { objects, initializer } = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      return buildAsyncGeneratorCreate({
        ...storageOperands(dependencies, tx),
        objectTypeIdx: dependencies.layouts.object.typeIndex,
        mapTypeIdx: dependencies.layouts.propMap.typeIndex,
        initializer,
        prototype: heldPrototype(objects, ASYNC_GENERATOR_PROTOTYPE_ID),
      });
    },
  },
  "js.object.async-generator-record": {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: GeneratorStorageDependencies, tx: PhysicalModuleReservations) =>
      buildAsyncGeneratorRecord(storageOperands(dependencies, tx)),
  },
} as const;
