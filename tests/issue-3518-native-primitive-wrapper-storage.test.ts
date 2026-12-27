// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it, vi } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  declareNativeObjectLayouts,
  reserveNativeObjectLayouts,
} from "../src/backend/wasmgc/resources/native-object-layouts.js";
import {
  reserveNativeStringLiteralResources,
  nativeStringTypeKeys,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import { reserveNativeSymbolCarrierResources } from "../src/backend/wasmgc/resources/native-symbol-carrier.js";
import {
  declareNativeBigIntResources,
  reserveNativeBigIntResources,
} from "../src/backend/wasmgc/resources/native-bigint.js";
import {
  declareNativePrimitiveWrapperLayouts,
  reserveNativePrimitiveWrapperLayouts,
} from "../src/backend/wasmgc/resources/native-primitive-wrapper-layouts.js";
import {
  declareNativePrimitiveWrapperStorageResources,
  reserveNativePrimitiveWrapperStorageResources,
  requireNativePrimitiveWrapperStorageReservations,
  fillNativePrimitiveWrapperStorageResources,
} from "../src/backend/wasmgc/resources/native-primitive-wrapper-storage.js";

const ext: ValType = { kind: "externref" },
  i32: ValType = { kind: "i32" };
const texts = ["hello", "", "\ud83d\ude00", "\ud800"];

function prerequisites(offset = false, mutableLayout = false, mutableObject = false) {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  if (offset)
    tx.reserveType("prefix", {
      kind: "rec",
      types: [
        { kind: "struct", name: "Prefix0", fields: [] },
        { kind: "struct", name: "Prefix1", fields: [{ name: "n", type: i32, mutable: false }] },
      ],
    });
  const prefix = offset ? tx.reserveFunction("prefix:fn", "prefix", { params: [], results: [] }) : undefined;
  const objectRequirements = { key: "objects", extensible: true as const };
  const originalObjectPlan = declareNativeObjectLayouts(objectRequirements);
  const objectPlan = mutableObject ? structuredClone(originalObjectPlan) : originalObjectPlan;
  const objects = reserveNativeObjectLayouts(tx, objectRequirements, objectPlan);
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: offset,
    literals: texts.map((value) => ({ value, encoding: "wtf16" as const })),
  });
  const symbols = reserveNativeSymbolCarrierResources(tx, "symbols", strings);
  const bigint = reserveNativeBigIntResources(tx, "bigint", declareNativeBigIntResources("bigint"));
  const layoutDependencies = { objects, objectPlan, strings, symbols };
  const declaredLayout = declareNativePrimitiveWrapperLayouts("wrappers", {
    object: objects.object.key,
    propMap: objects.propMap.key,
    anyString: nativeStringTypeKeys("strings").any,
    symbol: symbols.types.symbol.key,
  });
  const layoutPlan = mutableLayout ? structuredClone(declaredLayout) : declaredLayout;
  const layouts = reserveNativePrimitiveWrapperLayouts(tx, "wrappers", layoutPlan, layoutDependencies);
  const dependencies = { layouts, layoutPlan, layoutDependencies };
  return {
    module,
    tx,
    prefix,
    objects,
    objectPlan,
    strings,
    symbols,
    bigint,
    layouts,
    layoutPlan,
    layoutDependencies,
    dependencies,
  };
}

function declaration(f: ReturnType<typeof prerequisites>, key = "storage", initialCapacity = 8) {
  return declareNativePrimitiveWrapperStorageResources(
    key,
    {
      anyString: nativeStringTypeKeys("strings").any,
      symbol: f.symbols.types.symbol.key,
    },
    initialCapacity,
  );
}
function fixture(offset = false, mutablePlan = false, mutableLayout = false, mutableObject = false) {
  const f = prerequisites(offset, mutableLayout, mutableObject);
  const declared = declaration(f, "storage", offset ? 16 : 8);
  const plan = mutablePlan ? structuredClone(declared) : declared;
  const pack = reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", plan, f.dependencies);
  return { ...f, plan, pack };
}
type Fixture = ReturnType<typeof fixture>;
function current(f: Fixture) {
  return requireNativePrimitiveWrapperStorageReservations(f.tx, f.pack, f.plan, f.dependencies);
}
function populations(f: ReturnType<typeof prerequisites>) {
  return Object.fromEntries(
    Object.entries(f.module)
      .filter(([, value]) => Array.isArray(value))
      .map(([key, value]) => [key, [...(value as unknown[])]]),
  );
}
function unchanged(f: ReturnType<typeof prerequisites>, before: ReturnType<typeof populations>) {
  const after = populations(f);
  expect(Object.keys(after)).toEqual(Object.keys(before));
  for (const [key, rows] of Object.entries(before)) {
    expect(after[key]).toHaveLength(rows.length);
    expect(after[key]!.every((row, index) => Object.is(row, rows[index]))).toBe(true);
  }
}

describe("authenticated wrapper storage lifecycle", () => {
  it.each(["owner", "ledger", "plan", "dependencies"] as const)(
    "refuses copied/foreign %s after a positive",
    (role) => {
      const f = fixture();
      current(f);
      expect(() =>
        requireNativePrimitiveWrapperStorageReservations(
          role === "ledger" ? prerequisites().tx : f.tx,
          role === "owner" ? { ...f.pack } : f.pack,
          role === "plan" ? structuredClone(f.plan) : f.plan,
          role === "dependencies" ? { ...f.dependencies } : f.dependencies,
        ),
      ).toThrow(
        role === "plan"
          ? "declaration plan"
          : role === "dependencies"
            ? "dependency identity"
            : "foreign or copied owner",
      );
      expect(Object.is(current(f), f.pack)).toBe(true);
    },
  );

  it.each(["layouts", "layoutPlan", "layoutDependencies", "ledger"] as const)(
    "preflights authentic %s without allocation",
    (role) => {
      const f = prerequisites(),
        other = role === "ledger" ? prerequisites() : f;
      const bad =
        role === "ledger"
          ? other.dependencies
          : {
              ...f.dependencies,
              ...(role === "layouts" ? { layouts: { ...f.layouts } } : {}),
              ...(role === "layoutPlan" ? { layoutPlan: structuredClone(f.layoutPlan) } : {}),
              ...(role === "layoutDependencies" ? { layoutDependencies: { ...f.layoutDependencies } } : {}),
            };
      const before = populations(f),
        plan = declaration(f);
      expect(() => reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", plan, bad)).toThrow();
      unchanged(f, before);
      const pack = reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", plan, f.dependencies);
      expect(Object.is(requireNativePrimitiveWrapperStorageReservations(f.tx, pack, plan, f.dependencies), pack)).toBe(
        true,
      );
    },
  );

  it.each(["layouts", "layoutPlan", "layoutDependencies"] as const)("refuses changed borrowed %s identity", (role) => {
    const f = fixture();
    current(f);
    const original = f.dependencies[role];
    Object.defineProperty(f.dependencies, role, { value: { ...original }, configurable: true, writable: true });
    expect(() => current(f)).toThrow("changed dependency identity");
    Object.defineProperty(f.dependencies, role, { value: original });
    expect(Object.is(current(f), f.pack)).toBe(true);
  });

  it.each(["storage", "wrapper", "object"] as const)(
    "refuses a changed borrowed %s declaration after a positive",
    (role) => {
      const f = fixture(false, true, true, true);
      current(f);
      const plan = role === "storage" ? f.plan : role === "wrapper" ? f.layoutPlan : f.objectPlan;
      Object.defineProperty(plan.declarations[0]!, "role", { value: ["changed"] });
      expect(() => current(f)).toThrow(/changed|stale/);
    },
  );

  it.each(["layout", "payload", "prototype-root"] as const)(
    "refuses a mutated %s by the end of reservation",
    (role) => {
      const f = prerequisites();
      const type =
        role === "layout"
          ? f.layouts.types.Number.object
          : role === "payload"
            ? f.symbols.types.symbol.object
            : f.objects.object.object;
      if (type.kind !== "struct") throw Error("expected actual struct");
      type.fields.at(-1)!.mutable = !type.fields.at(-1)!.mutable;
      // A pack check may refuse the reservation; otherwise the layout audit refuses at the freeze.
      expect(() => {
        reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", declaration(f), f.dependencies);
        f.tx.freezeReservations();
      }).toThrow();
    },
  );

  it.each(["first", "last"] as const)("preflights the %s key collision before any append", (where) => {
    const f = prerequisites(),
      plan = declaration(f);
    f.tx.reserveFunction(where === "first" ? "storage:Boolean:allocation" : "storage:BigInt:read", "collision", {
      params: [],
      results: [],
    });
    const before = populations(f);
    expect(() => reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", plan, f.dependencies)).toThrow(
      "duplicate planned resource key",
    );
    unchanged(f, before);
  });

  it.each(["name", "signature", "omitted", "extra", "steps", "payload-key"] as const)(
    "rejects substituted %s in the complete declaration plan",
    (change) => {
      const f = prerequisites(),
        good = declaration(f),
        bad = structuredClone(good);
      const first = bad.declarations[0]!;
      if (first.space !== "function") throw Error("expected real function declaration");
      if (change === "name") Object.defineProperty(first, "name", { value: "wrong" });
      if (change === "signature")
        Object.defineProperty(first, "signature", { value: { params: [ext], results: [ext] } });
      if (change === "omitted") (bad.declarations as unknown[]).pop();
      if (change === "extra") (bad.declarations as unknown[]).push({ ...first, key: "extra" });
      if (change === "steps") (bad.reservationSteps as unknown[]).reverse();
      if (change === "payload-key") {
        const row = bad.declarations[4]!;
        if (row.space !== "function") throw Error("expected String declaration");
        Object.defineProperty(row.signature.params[1]!, "typeKey", { value: f.symbols.types.symbol.key });
      }
      const before = populations(f);
      expect(() => reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", bad, f.dependencies)).toThrow(
        "substituted declaration plan",
      );
      unchanged(f, before);
      expect(reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", good, f.dependencies).read.BigInt.key).toBe(
        "storage:BigInt:read",
      );
    },
  );

  it.each([0, -1, 3, 1.5, NaN, Infinity, 0x80000000])("rejects invalid capacity %s without allocation", (value) => {
    const f = prerequisites(),
      bad = structuredClone(declaration(f));
    Object.defineProperty(bad, "initialCapacity", { value });
    const before = populations(f);
    expect(() => reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", bad, f.dependencies)).toThrow(
      "invalid initial capacity",
    );
    unchanged(f, before);
  });

  it.each(["missing", "inherited", "getter"] as const)(
    "rejects %s dependency data without executing an accessor",
    (mode) => {
      const f = prerequisites(),
        getter = vi.fn(() => f.layouts);
      const bad = { ...f.dependencies };
      Reflect.deleteProperty(bad, "layouts");
      if (mode === "inherited") Object.setPrototypeOf(bad, { layouts: f.layouts });
      if (mode === "getter") Object.defineProperty(bad, "layouts", { get: getter });
      const before = populations(f);
      expect(() => reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", declaration(f), bad)).toThrow(
        "missing or non-data field layouts",
      );
      expect(getter).not.toHaveBeenCalled();
      unchanged(f, before);
    },
  );

  it("rejects borrowed dependencies changed into getters without running them", () => {
    const f = fixture();
    current(f);
    const getter = vi.fn(() => f.layouts);
    Object.defineProperty(f.dependencies, "layouts", { get: getter });
    expect(() => current(f)).toThrow("missing or non-data field layouts");
    expect(getter).not.toHaveBeenCalled();
  });

  it("rejects accessor capacity and signature data before allocation without invoking them", () => {
    for (const field of ["capacity", "signature"] as const) {
      const f = prerequisites(),
        bad = structuredClone(declaration(f)),
        getter = vi.fn();
      if (field === "capacity") Object.defineProperty(bad, "initialCapacity", { get: getter });
      else Object.defineProperty(bad.declarations[0]!, "signature", { get: getter });
      const before = populations(f);
      expect(() => reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", bad, f.dependencies)).toThrow();
      expect(getter).not.toHaveBeenCalled();
      unchanged(f, before);
    }
  });

  it("accepts an equal construction-plan copy but binds only that exact identity", () => {
    const f = fixture(false, true);
    current(f);
    expect(Object.isFrozen(f.plan)).toBe(false);
    expect(() =>
      requireNativePrimitiveWrapperStorageReservations(f.tx, f.pack, structuredClone(f.plan), f.dependencies),
    ).toThrow("declaration plan");
    expect(Object.is(current(f), f.pack)).toBe(true);
  });

  it("refuses reserve after freeze without appending resources", () => {
    const f = prerequisites();
    f.tx.freezeReservations();
    const before = populations(f);
    expect(() =>
      reserveNativePrimitiveWrapperStorageResources(f.tx, "storage", declaration(f), f.dependencies),
    ).toThrow("invalid reservation phase");
    unchanged(f, before);
  });

  it("refuses changed nested prerequisite identities after a positive", () => {
    const f = fixture();
    current(f);
    f.layoutDependencies.strings = { ...f.strings };
    expect(() => current(f)).toThrow("changed dependency identity");
  });

  it("rejects a foreign fill ledger without changing either transaction", () => {
    const f = fixture(),
      other = fixture(),
      a = populations(f),
      b = populations(other);
    expect(() => fillNativePrimitiveWrapperStorageResources(other.tx, f.pack)).toThrow("foreign or copied owner");
    unchanged(f, a);
    unchanged(other, b);
    expect(Object.is(current(f), f.pack)).toBe(true);
    expect(Object.is(current(other), other.pack)).toBe(true);
  });
});
