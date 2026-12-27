// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  reserveNativeErrorResources,
  requireNativeErrorReservations,
  fillNativeErrorResources,
  requireCompletedNativeErrors,
} from "../src/backend/wasmgc/resources/native-errors.js";
import {
  reserveNativeStringLiteralResources,
  fillNativeStringLiteralResources,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import {
  declareNativeObjectStorageResources,
  reserveNativeObjectStorageResources,
  requireNativeObjectStorageReservations,
  fillNativeObjectStorageResources,
  requireCompletedNativeObjectStorage,
  nativeObjectStorageReservationInventory,
} from "../src/backend/wasmgc/resources/native-object-storage.js";
import { objectStorageFixture, fillStorageDependencies } from "./helpers/native-object-write-fixture.js";
const complete = (f: ReturnType<typeof objectStorageFixture>) => {
  f.tx.freezeReservations();
  fillStorageDependencies(f);
  fillNativeObjectStorageResources(f.tx, f.pack);
  return requireCompletedNativeObjectStorage(f.tx, f.pack, f.dependencies);
};
const noAllocation = (f: ReturnType<typeof objectStorageFixture>, run: () => unknown) => {
  const before = structuredClone(f.module);
  expect(run).toThrow();
  expect(f.module).toStrictEqual(before);
};
function errorFixture() {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module);
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: false,
    literals: [{ value: "TypeError", encoding: "wtf16" }],
  });
  const requirements = { key: "errors" },
    dependencies = { strings, typeErrorTag: -11 };
  const pack = reserveNativeErrorResources(tx, requirements, dependencies);
  return { module, tx, strings, requirements, dependencies, pack };
}
describe("canonical TypeError dependency assertions", () => {
  it("authenticates reservations separately from actual canonical completion", () => {
    const f = errorFixture();
    expect(Object.is(requireNativeErrorReservations(f.tx, f.pack, f.requirements, f.dependencies), f.pack)).toBe(true);
    f.tx.freezeReservations();
    fillNativeStringLiteralResources(f.tx, f.strings);
    expect(() => requireCompletedNativeErrors(f.tx, f.pack, f.requirements, f.dependencies)).toThrow(
      "missing canonical fill",
    );
    fillNativeErrorResources(f.tx, f.pack);
    expect(Object.is(requireCompletedNativeErrors(f.tx, f.pack, f.requirements, f.dependencies), f.pack)).toBe(true);
    expect(f.module.exports).toEqual([]);
  });
  it.each(["pack", "requirements", "dependencies"] as const)("rejects copied %s authority", (role) => {
    const f = errorFixture();
    expect(() =>
      requireNativeErrorReservations(
        f.tx,
        role === "pack" ? { ...f.pack } : f.pack,
        role === "requirements" ? { ...f.requirements } : f.requirements,
        role === "dependencies" ? { ...f.dependencies } : f.dependencies,
      ),
    ).toThrow();
  });
  it("rejects a foreign ledger and changed dependency tag", () => {
    const f = errorFixture(),
      other = errorFixture();
    expect(() => requireNativeErrorReservations(other.tx, f.pack, f.requirements, f.dependencies)).toThrow("foreign");
    f.dependencies.typeErrorTag = -12;
    expect(() => requireNativeErrorReservations(f.tx, f.pack, f.requirements, f.dependencies)).toThrow("substituted");
  });
  it("does not certify a byte-shaped external fill as the canonical owner", () => {
    const f = errorFixture();
    f.tx.freezeReservations();
    fillNativeStringLiteralResources(f.tx, f.strings);
    f.tx.fillFunction(f.pack.newTypeError, { locals: [], body: [{ op: "local.get", index: 0 }] });
    expect(() => requireCompletedNativeErrors(f.tx, f.pack, f.requirements, f.dependencies)).toThrow(
      "missing canonical fill",
    );
    expect(() => fillNativeErrorResources(f.tx, f.pack)).toThrow("duplicate function fill");
  });
  it("checks the complete key batch before appending a type", () => {
    const f = errorFixture();
    f.tx.reserveFunction("next:new-TypeError", "collision", { params: [], results: [] });
    const before = structuredClone(f.module);
    expect(() => reserveNativeErrorResources(f.tx, { key: "next" }, f.dependencies)).toThrow();
    expect(f.module).toStrictEqual(before);
  });
  it("rejects descriptor mutation after a genuine successful fill", () => {
    const f = errorFixture();
    f.tx.freezeReservations();
    fillNativeStringLiteralResources(f.tx, f.strings);
    fillNativeErrorResources(f.tx, f.pack);
    requireCompletedNativeErrors(f.tx, f.pack, f.requirements, f.dependencies);
    f.pack.newTypeError.object.body.push({ op: "nop" });
    expect(() => f.tx.seal()).toThrow("altered completed function");
  });
});
describe("issued ordinary storage prerequisite", () => {
  it("declares and completes every owned slot without publishing", () => {
    const f = objectStorageFixture(true),
      before = nativeObjectStorageReservationInventory(f.tx, f.pack);
    expect(before.functions).toHaveLength(5);
    expect(before.plan.declarations).toHaveLength(5);
    expect(Object.is(requireNativeObjectStorageReservations(f.tx, f.pack, f.dependencies), f.pack)).toBe(true);
    expect(f.module.exports).toEqual([]);
    expect(Object.is(complete(f), f.pack)).toBe(true);
    expect(
      nativeObjectStorageReservationInventory(f.tx, f.pack).functions.every((v, i) =>
        Object.is(v, before.functions[i]),
      ),
    ).toBe(true);
    expect(f.module.exports).toEqual([]);
  });
  it.each(["lookup", "lookupDependencies"] as const)("rejects copied %s before allocation", (role) => {
    const f = objectStorageFixture(),
      deps = { ...f.dependencies, [role]: { ...f.dependencies[role] } };
    noAllocation(f, () =>
      reserveNativeObjectStorageResources(
        f.tx,
        "copy",
        deps,
        declareNativeObjectStorageResources("copy", f.layouts.object.key),
      ),
    );
  });
  it("rejects a foreign lookup owner before allocation", () => {
    const f = objectStorageFixture(),
      other = objectStorageFixture();
    noAllocation(f, () =>
      reserveNativeObjectStorageResources(
        f.tx,
        "other",
        other.dependencies,
        declareNativeObjectStorageResources("other", f.layouts.object.key),
      ),
    );
  });
  it("rejects a changed plan before allocation", () => {
    const f = objectStorageFixture(),
      plan = structuredClone(f.plan),
      row = plan.declarations[0]!;
    if (row.space !== "function") throw Error("missing positive function row");
    (row.signature.results as { kind: string }[])[0] = { kind: "f64" };
    noAllocation(f, () => reserveNativeObjectStorageResources(f.tx, "storage", f.dependencies, plan));
  });
  it("preflights the last resource key before allocating the first", () => {
    const f = objectStorageFixture(),
      plan = declareNativeObjectStorageResources("next", f.layouts.object.key);
    f.tx.reserveFunction("next:grow", "collision", { params: [], results: [] });
    noAllocation(f, () => reserveNativeObjectStorageResources(f.tx, "next", f.dependencies, plan));
  });
  it("rejects copied owner and substituted expected dependency identity", () => {
    const f = objectStorageFixture();
    expect(() => requireNativeObjectStorageReservations(f.tx, { ...f.pack }, f.dependencies)).toThrow(
      "foreign or copied",
    );
    expect(() => requireNativeObjectStorageReservations(f.tx, f.pack, { ...f.dependencies })).toThrow(
      "foreign expected",
    );
  });
  it("requires actual lookup completion before writing any body", () => {
    const f = objectStorageFixture();
    f.tx.freezeReservations();
    const before = structuredClone(f.module);
    expect(() => fillNativeObjectStorageResources(f.tx, f.pack)).toThrow("missing canonical fill");
    expect(f.module).toStrictEqual(before);
  });
  it("detects dependency substitution after reservation", () => {
    const f = objectStorageFixture();
    f.dependencies.lookup = { ...f.lookup };
    expect(() => requireNativeObjectStorageReservations(f.tx, f.pack, f.dependencies)).toThrow(
      "substituted dependency",
    );
  });
  it("refuses completion after external prefill and duplicate fill", () => {
    const f = objectStorageFixture();
    f.tx.freezeReservations();
    fillStorageDependencies(f);
    f.tx.fillFunction(f.pack.createDefault, { locals: [], body: [{ op: "ref.null.extern" }] });
    expect(() => requireCompletedNativeObjectStorage(f.tx, f.pack, f.dependencies)).toThrow("missing canonical fill");
    expect(() => fillNativeObjectStorageResources(f.tx, f.pack)).toThrow("duplicate function fill");
    expect(f.tx.state).toBe("failed");
  });
  it("rejects mutation of a completed body", () => {
    const f = objectStorageFixture();
    complete(f);
    f.pack.grow.object.body.push({ op: "nop" });
    expect(() => f.tx.seal()).toThrow("altered completed function");
  });
});
