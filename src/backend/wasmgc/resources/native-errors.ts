// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { preparedValidationEnabled } from "../../../shared/contracts/prepared-validation.js";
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
import {
  NATIVE_ERROR_CONSTRUCTORS,
  NATIVE_ERROR_TAGS,
  type RaisedErrorName,
} from "../../../runtime/contracts/native-realm-catalog.js";

export interface NativeErrorDependencies {
  readonly strings: NativeStringLiteralReservations;
  /** Supplied from the tag authority (`NATIVE_ERROR_TAGS`); no second builtin catalog. */
  readonly typeErrorTag: number;
  /** (#7350 B3e, #7699) The same, for each error the requirements raise, exactly where they name it. */
  readonly raisedTags?: Readonly<Partial<Record<RaisedErrorName, number>>>;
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
  /** The constructor of each error the requirements raise. */
  readonly raised: Readonly<Partial<Record<RaisedErrorName, FunctionReservation>>>;
}
type ErrorName = keyof typeof NATIVE_ERROR_TAGS;
export interface NativeErrorRequirements {
  readonly key: string;
  /**
   * (#7350 B3e) The errors the program raises (a RangeError: `js.object.create-range-error`; (#7699) a SyntaxError:
   * `js.object.construct-regexp`), in `NATIVE_ERROR_TAGS` order: only these are reserved.
   */
  readonly raises?: readonly RaisedErrorName[];
}
/** One error the pack builds: its name and its constructor's reservation. */
interface BuiltError {
  readonly name: ErrorName;
  readonly token: FunctionReservation;
}
const owners = new WeakMap<
  NativeErrorReservations,
  {
    tx: PhysicalModuleReservations;
    requirements: NativeErrorRequirements;
    key: string;
    sourceDependencies: NativeErrorDependencies;
    dependencies: NativeErrorDependencies;
    errors: readonly BuiltError[];
    filled: boolean;
  }
>();

export function reserveNativeErrorResources(
  tx: PhysicalModuleReservations,
  requirements: NativeErrorRequirements,
  dependencies: NativeErrorDependencies,
): NativeErrorReservations {
  if (!requirements.key || tx.state !== "reserving") throw new Error("native errors: invalid reservation phase/key");
  const tags: Partial<Record<ErrorName, number>> = { TypeError: dependencies.typeErrorTag, ...dependencies.raisedTags };
  const names: readonly ErrorName[] = ["TypeError", ...(requirements.raises ?? [])];
  for (const name of names) {
    // ABI invariant, not a replacement catalog. The parent supplies the canonical value.
    if (tags[name] !== NATIVE_ERROR_TAGS[name]) throw new Error(`native errors: incorrect ${name} tag`);
    requireNativeStringLiteral(tx, dependencies.strings, name);
  }
  tx.assertReservationKeysAvailable([
    `${requirements.key}:type`,
    ...names.map((name) => `${requirements.key}:new-${name}`),
  ]);
  const type = tx.reserveType(`${requirements.key}:type`, createErrorStructType());
  tx.internFunctionType([{ kind: "externref" }], [{ kind: "externref" }], "__new_TypeError_type");
  const reserveNew = (name: ErrorName): BuiltError => ({
    name,
    token: tx.reserveFunction(`${requirements.key}:new-${name}`, `__new_${name}`, {
      params: [{ kind: "externref" }],
      results: [{ kind: "externref" }],
    }),
  });
  const errors = names.map(reserveNew);
  const token = (name: ErrorName) => errors.find((error) => error.name === name)!.token;
  const pack = Object.freeze({
    type,
    newTypeError: token("TypeError"),
    raised: Object.freeze(Object.fromEntries((requirements.raises ?? []).map((name) => [name, token(name)]))),
  });
  owners.set(pack, {
    tx,
    requirements,
    key: requirements.key,
    sourceDependencies: dependencies,
    dependencies: Object.freeze({ ...dependencies }),
    errors: Object.freeze(errors),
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
    owner.dependencies.raisedTags !== expectedDependencies.raisedTags ||
    owner.dependencies.create !== expectedDependencies.create
  )
    throw new Error("native errors: substituted or stale producer inputs");
  // The rest re-proves what the reservation has checked (#7380).
  if (!preparedValidationEnabled()) return pack;
  for (const error of owner.errors) requireNativeStringLiteral(tx, expectedDependencies.strings, error.name);
  if (tx.state === "reserving") tx.assertTypeReservation(pack.type);
  else {
    if (tx.physicalIndex(pack.type) !== pack.type.typeIndex)
      throw new Error("native errors: stale error layout coordinate");
    for (const error of owner.errors) tx.physicalIndex(error.token);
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
  const owner = owners.get(pack)!;
  if (!owner.filled) throw new Error("native errors: incomplete producer; missing canonical fill");
  for (const error of owner.errors) tx.assertCompletedReservation(error.token);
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
  for (const error of owner.errors) {
    const name = requireNativeStringLiteral(tx, owner.dependencies.strings, error.name);
    tx.fillFunction(error.token, {
      locals: [],
      body: create
        ? [
            { op: "local.get", index: 0 },
            { op: "i32.const", value: NATIVE_ERROR_CONSTRUCTORS.indexOf(error.name) },
            { op: "call", funcIdx: create.handle },
          ]
        : buildErrorConstructorBody(
            pack.type.typeIndex,
            NATIVE_ERROR_TAGS[error.name],
            1,
            name.kind === "global"
              ? { kind: "global", index: tx.physicalIndex(name.global), representation: "gc" }
              : { kind: "callable", handle: name.function.handle, representation: "gc" },
          ),
    });
  }
  owner.filled = true;
}
