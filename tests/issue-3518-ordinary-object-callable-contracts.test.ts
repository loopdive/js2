// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { irIntrinsicFuncRef, irRuntimeFuncRef, irImportFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrType } from "../src/ir/core/types.js";
import { irRuntimeCallableDeclaration } from "../src/ir/runtime/callable-declarations.js";
import { ORDINARY_OBJECT_RUNTIME_FEATURES } from "../src/ir/runtime/contracts/manifest.js";
import { RuntimeManifestBuilder } from "../src/ir/runtime/manifest.js";

const REF: IrType = { kind: "val", val: { kind: "externref" } };
const FLAGS: IrType = { kind: "val", val: { kind: "f64" } };
const BOOL: IrType = { kind: "val", val: { kind: "i32", boolean: true } };
const CONTRACTS = [
  ["js.object.create-default", [], [REF]],
  ["js.object.create-null", [], [REF]],
  ["js.object.create-with-prototype", [REF], [REF]],
  ["js.object.define-data", [REF, REF, REF, FLAGS], []],
  ["js.object.define-accessor", [REF, REF, REF, REF, FLAGS], []],
  ["js.object.define-attributes", [REF, REF, FLAGS], []],
  ["js.object.get", [REF, REF, REF], [REF]],
  ["js.object.data-property", [REF, REF], [REF]],
  // (#8552) the same operations on an integer index, a Number
  ["js.object.get-index", [REF, FLAGS], [REF]],
  ["js.object.has-index", [REF, FLAGS], [BOOL]],
  ["js.object.set-index", [REF, FLAGS, REF], [BOOL]],
  ["js.object.create-index", [REF, FLAGS, REF], []],
  ["js.object.delete-index", [REF, FLAGS], [BOOL]],
  ["js.object.has", [REF, REF], [BOOL]],
  // (#7354 O4) the dynamic-value legalization's RequireObjectCoercible TypeError
  ["js.object.create-type-error", [REF], [REF]],
  // (#7350 B3e) its RangeError twin, Number.prototype.toString's radix outside 2–36
  ["js.object.create-range-error", [REF], [REF]],
  // (#10075) the error of another language, its name and message
  ["js.object.create-raised-error", [REF, REF], [REF]],
  // (#7354 O3) OrdinarySet, its original receiver beside the object, as Get's
  ["js.object.set", [REF, REF, REF, REF], [BOOL]],
  ["js.object.set-primitive", [REF, REF, REF, REF], [BOOL]],
  // (#7354 G1, #7352) a realm brand of an object ([[ErrorData]], an array), an error's creation (message, constructor selector), and
  // Error.prototype.toString; a built-in function object by its selector
  ["js.object.has-brand", [REF, { kind: "val", val: { kind: "i32" } }], [BOOL]],
  ["js.object.create-error", [REF, { kind: "val", val: { kind: "i32" } }], [REF]],
  ["js.object.error-to-string", [REF, REF], [REF]],
  ["js.object.intrinsic", [{ kind: "val", val: { kind: "i32" } }], [REF]],
  // (#7354 C2) OrdinaryHasInstance's prototype-chain walk
  ["js.object.inherits", [REF, REF], [BOOL]],
  // (#7354 O1) the realm's half of Object.defineProperty / defineProperties / getOwnPropertyDescriptor
  ["js.object.reflect-array-length", [REF, REF, REF], [BOOL]],
  ["js.object.descriptor-define", [REF, REF, REF], []],
  ["js.object.define-element-data", [REF, REF, REF, FLAGS], []],
  ["js.object.descriptors-define", [REF, REF], []],
  ["js.object.own-descriptor", [REF, REF], [REF]],
  // (#7471) OrdinaryDelete of a canonical key
  ["js.object.delete", [REF, REF], [BOOL]],
  // (#7377) EnumerateObjectProperties as a snapshot list, the list's length and its key at an index
  ["js.object.for-in-keys", [REF], [REF]],
  ["js.object.try-sum-integers", [REF], [FLAGS]],
  ["js.object.try-count-truthy", [REF], [{ kind: "val", val: { kind: "i32" } }]],
  [
    "js.object.try-joined-key-length",
    [REF, { kind: "val", val: { kind: "i32" } }],
    [{ kind: "val", val: { kind: "i32" } }],
  ],
  ["js.object.try-joined-keys", [REF, REF, { kind: "val", val: { kind: "i32" } }], [REF]],
  ["js.object.key-list-create", [], [REF]],
  ["js.object.key-list-push", [REF, REF], []],
  ["js.object.key-list-length", [REF], [{ kind: "val", val: { kind: "i32" } }]],
  ["js.object.key-list-get", [REF, { kind: "val", val: { kind: "i32" } }], [REF]],
] as const;

describe("ordinary object semantic contracts", () => {
  it("declares prototype modes, descriptor presence, original receiver and boolean Has independently", () => {
    // Every feature of the manifest's list has its declaration; the table gives the signatures they carry.
    for (const feature of ORDINARY_OBJECT_RUNTIME_FEATURES)
      expect(irRuntimeCallableDeclaration(irIntrinsicFuncRef(feature))).toMatchObject({ feature });
    for (const [name, params, results] of CONTRACTS) {
      const declaration = irRuntimeCallableDeclaration(irIntrinsicFuncRef(name));
      expect(declaration).toMatchObject({ feature: name, params, results });
    }
  });

  it.each(CONTRACTS)("requires the exact semantic binding for %s", (name) => {
    const declared = irRuntimeCallableDeclaration(irIntrinsicFuncRef(name));
    expect(declared).toBeDefined();
    expect(irRuntimeCallableDeclaration(irIntrinsicFuncRef(name, "renamed diagnostic"))).toBe(declared);
    expect(irRuntimeCallableDeclaration(irRuntimeFuncRef(name))).toBeUndefined();
    expect(irRuntimeCallableDeclaration(irImportFuncRef("env", name))).toBeUndefined();
    expect(irRuntimeCallableDeclaration(irIntrinsicFuncRef(name + ".foreign", name))).toBeUndefined();
    expect(Object.isFrozen(declared)).toBe(true);
    expect(Object.isFrozen(declared!.params)).toBe(true);
    expect(Object.isFrozen(declared!.results)).toBe(true);
    expect(Reflect.set(declared!, "feature", "js.object.get")).toBe(false);
  });

  it.each(["toString", "constructor", "__proto__", "object.new", "object.get", "object.set"])(
    "does not turn inherited names or fixed-field operations into an ordinary contract: %s",
    (name) => expect(irRuntimeCallableDeclaration(irIntrinsicFuncRef(name))).toBeUndefined(),
  );

  // On standalone each contract has one provider, its native one: the manifest lists all of them
  // (`ORDINARY_OBJECT_RUNTIME_PROVIDER_IDS`). Selecting a provider is not serving it: since #7354 O1 the native
  // realm serves create-default, define-data and get; (#7354 O4, O3, O2b) create-type-error, set and has; (#7354 G1) has-brand, create-error, error-to-string and intrinsic.
  it.each(CONTRACTS)("selects the native provider for %s on standalone, whatever the backend", (name) => {
    for (const backend of ["wasmgc", "linear"] as const) {
      const builder = new RuntimeManifestBuilder({ target: "standalone", backend });
      builder.requestFeature(name);
      expect(builder.freeze().providers.map((provider) => provider.id)).toEqual([`native.${name}`]);
    }
  });

  // Every other policy still has no provider: the declaration alone materializes nothing there.
  const ELSEWHERE = [
    { target: "wasi", backend: "wasmgc" },
    { target: "wasi", backend: "linear" },
    { target: "host", backend: "wasmgc" },
    { target: "host", backend: "linear" },
  ] as const;
  it.each(CONTRACTS)("cannot materialize %s merely because its semantic declaration exists", (name) => {
    for (const policy of ELSEWHERE) {
      const builder = new RuntimeManifestBuilder(policy);
      builder.requestFeature(name);
      expect(() => builder.freeze(), JSON.stringify(policy)).toThrow(
        expect.objectContaining({
          code: "provider-target-unavailable",
          message: `${name} requires the standalone target`,
        }),
      );
    }
  });
});
