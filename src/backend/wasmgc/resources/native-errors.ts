// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type {
  PhysicalModuleReservations,
  TypeReservation,
  FunctionReservation,
} from "../../../wasm/physical/module-reservations.js";
import { createErrorStructType } from "../../../runtime/wasmgc/values/string-layouts.js";
import { buildErrorConstructorBody } from "../../../runtime/wasmgc/values/error-bodies.js";
import {
  requireNativeStringLiteral,
  requireCompletedNativeStringLiterals,
  type NativeStringLiteralReservations,
} from "./native-string-literals.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import { NATIVE_ERROR_CONSTRUCTORS, NATIVE_ERROR_TAGS } from "../../../runtime/contracts/native-realm-catalog.js";

export interface NativeErrorDependencies {
  readonly strings: NativeStringLiteralReservations;
  /** Supplied from the tag authority (`NATIVE_ERROR_TAGS`); no second builtin catalog. */
  readonly typeErrorTag: number;
  /** (#7350 B3e) The same, for the RangeError, exactly where the requirements name it. */
  readonly rangeErrorTag?: number;
  /**
   * (#7354 G1) Where the realm holds the Error family, its error creation `(message, selector)`: every realm TypeError
   * is then an ordinary object of %TypeError.prototype%, the one representation a program that can read an error has.
   * Elsewhere no program code reads a thrown value, and `$Error_struct` stays.
   */
  readonly create?: FunctionReservation;
}
export interface NativeErrorReservations {
  readonly type: TypeReservation;
  readonly newTypeError: FunctionReservation;
  readonly newRangeError?: FunctionReservation;
}
export interface NativeErrorRequirements {
  readonly key: string;
  /** (#7350 B3e) The program raises a RangeError (`js.object.create-range-error`): only then is it reserved. */
  readonly rangeError?: true;
}
/** The errors `requirements` builds, each with its tag dependency and its reservation. */
const KINDS = [
  { name: "TypeError", tag: "typeErrorTag", token: "newTypeError" },
  { name: "RangeError", tag: "rangeErrorTag", token: "newRangeError" },
] as const;
const kindsOf = (requirements: NativeErrorRequirements) =>
  KINDS.filter((kind) => kind.name === "TypeError" || requirements.rangeError === true);
const owners = new WeakMap<
  NativeErrorReservations,
  {
    tx: PhysicalModuleReservations;
    requirements: NativeErrorRequirements;
    key: string;
    sourceDependencies: NativeErrorDependencies;
    dependencies: NativeErrorDependencies;
    filled: boolean;
  }
>();

export function reserveNativeErrorResources(
  tx: PhysicalModuleReservations,
  requirements: NativeErrorRequirements,
  dependencies: NativeErrorDependencies,
): NativeErrorReservations {
  if (!requirements.key || tx.state !== "reserving") throw new Error("native errors: invalid reservation phase/key");
  const kinds = kindsOf(requirements);
  for (const kind of kinds) {
    // ABI invariant, not a replacement catalog. The parent supplies the canonical value.
    if (dependencies[kind.tag] !== NATIVE_ERROR_TAGS[kind.name])
      throw new Error(`native errors: incorrect ${kind.name} tag`);
    requireNativeStringLiteral(tx, dependencies.strings, kind.name);
  }
  tx.assertReservationKeysAvailable([
    `${requirements.key}:type`,
    ...kinds.map((kind) => `${requirements.key}:new-${kind.name}`),
  ]);
  const type = tx.reserveType(`${requirements.key}:type`, createErrorStructType());
  tx.internFunctionType([{ kind: "externref" }], [{ kind: "externref" }], "__new_TypeError_type");
  const tokens = Object.fromEntries(
    kinds.map((kind) => [
      kind.token,
      tx.reserveFunction(`${requirements.key}:new-${kind.name}`, `__new_${kind.name}`, {
        params: [{ kind: "externref" }],
        results: [{ kind: "externref" }],
      }),
    ]),
  ) as { newTypeError: FunctionReservation; newRangeError?: FunctionReservation };
  const pack = Object.freeze({ type, ...tokens });
  owners.set(pack, {
    tx,
    requirements,
    key: requirements.key,
    sourceDependencies: dependencies,
    dependencies: Object.freeze({ ...dependencies }),
    filled: false,
  });
  return pack;
}

/** Read-only cycle join: original producer inputs plus the live ledger layout. */
export function requireNativeErrorReservations(
  tx: PhysicalModuleReservations,
  pack: NativeErrorReservations,
  expectedRequirements: NativeErrorRequirements,
  expectedDependencies: NativeErrorDependencies,
): NativeErrorReservations {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) throw new Error("native errors: foreign or forged resource owner");
  if (
    owner.requirements !== expectedRequirements ||
    owner.key !== expectedRequirements.key ||
    owner.sourceDependencies !== expectedDependencies ||
    owner.dependencies.strings !== expectedDependencies.strings ||
    owner.dependencies.typeErrorTag !== expectedDependencies.typeErrorTag ||
    owner.dependencies.rangeErrorTag !== expectedDependencies.rangeErrorTag ||
    owner.dependencies.create !== expectedDependencies.create
  )
    throw new Error("native errors: substituted or stale producer inputs");
  const kinds = kindsOf(expectedRequirements);
  for (const kind of kinds) requireNativeStringLiteral(tx, expectedDependencies.strings, kind.name);
  if (tx.state === "reserving") tx.assertTypeReservation(pack.type);
  else {
    if (tx.physicalIndex(pack.type) !== pack.type.typeIndex)
      throw new Error("native errors: stale error layout coordinate");
    for (const kind of kinds) tx.physicalIndex(pack[kind.token]!);
  }
  if (preparedIrDataMismatch(pack.type.object, createErrorStructType()) !== undefined)
    throw new Error("native errors: altered error layout");
  return pack;
}

export function requireCompletedNativeErrors(
  tx: PhysicalModuleReservations,
  pack: NativeErrorReservations,
  expectedRequirements: NativeErrorRequirements,
  expectedDependencies: NativeErrorDependencies,
): NativeErrorReservations {
  requireNativeErrorReservations(tx, pack, expectedRequirements, expectedDependencies);
  if (!owners.get(pack)!.filled) throw new Error("native errors: incomplete producer; missing canonical fill");
  for (const kind of kindsOf(expectedRequirements)) tx.assertCompletedReservation(pack[kind.token]!);
  requireCompletedNativeStringLiterals(tx, expectedDependencies.strings);
  return pack;
}

export function fillNativeErrorResources(tx: PhysicalModuleReservations, pack: NativeErrorReservations): void {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) throw new Error("native errors: foreign or forged resource owner");
  requireNativeErrorReservations(tx, pack, owner.requirements, owner.sourceDependencies);
  if (owner.filled) throw new Error("native errors: duplicate fill");
  tx.physicalIndex(pack.type);
  const { create } = owner.dependencies;
  for (const kind of kindsOf(owner.requirements)) {
    const name = requireNativeStringLiteral(tx, owner.dependencies.strings, kind.name);
    tx.fillFunction(pack[kind.token]!, {
      locals: [],
      body: create
        ? [
            { op: "local.get", index: 0 },
            { op: "i32.const", value: NATIVE_ERROR_CONSTRUCTORS.indexOf(kind.name) },
            { op: "call", funcIdx: create.handle },
          ]
        : buildErrorConstructorBody(
            pack.type.typeIndex,
            owner.dependencies[kind.tag]!,
            1,
            name.kind === "global"
              ? { kind: "global", index: tx.physicalIndex(name.global), representation: "gc" }
              : { kind: "callable", handle: name.function.handle, representation: "gc" },
          ),
    });
  }
  owner.filled = true;
}
