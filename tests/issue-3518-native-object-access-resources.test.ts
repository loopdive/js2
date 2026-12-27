// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import {
  nativeObjectLookupReservationInventory,
  reserveNativeObjectLookupResources,
  requireNativeObjectLookupReservations,
  fillNativeObjectLookupResources,
  requireCompletedNativeObjectLookup,
} from "../src/backend/wasmgc/resources/native-object-access.js";
import { declareNativeObjectAccessResources } from "../src/backend/wasmgc/resources/native-object-access-declarations.js";
import {
  ORDINARY_OBJECT_READ_ENCODING,
  ORDINARY_OBJECT_READ_STATUS,
} from "../src/runtime/wasmgc/values/ordinary-object-access-bodies.js";
import {
  objectLookupFixture,
  completeObjectLookupFixture,
  fillObjectLookupDependencies,
  type ObjectLookupFixture,
} from "./helpers/native-object-access-fixture.js";
function noAllocation(f: ObjectLookupFixture, run: () => unknown): void {
  const before = structuredClone(f.module),
    arrays = [f.module.types, f.module.functions, f.module.globals];
  expect(run).toThrow();
  expect(f.module).toStrictEqual(before);
  expect([f.module.types, f.module.functions, f.module.globals].every((v, i) => Object.is(v, arrays[i]))).toBe(true);
}
describe("issued ordinary key/lookup subgraph", () => {
  it("declares six joined functions and completes only its actual five-slot lookup owner", () => {
    const f = objectLookupFixture(true, true),
      inventory = nativeObjectLookupReservationInventory(f.tx, f.pack);
    const aggregate = declareNativeObjectAccessResources("reads", {
      object: "objects:object",
      propEntry: "objects:entry",
      nativeString: "strings:flat",
    });
    expect(aggregate.declarations.map((row) => row.role)).toEqual(
      ["hash", "keyEquals", "findOwn", "lookup", "has", "get"].map((role) => ["ordinary-object-access", role]),
    );
    expect(inventory.functions).toHaveLength(5);
    expect(inventory.plan.declarations).toHaveLength(5);
    expect(Object.is(requireNativeObjectLookupReservations(f.tx, f.pack, f.dependencies), f.pack)).toBe(true);
    expect(f.module.exports).toEqual([]);
    completeObjectLookupFixture(f);
    expect(Object.is(requireCompletedNativeObjectLookup(f.tx, f.pack, f.dependencies), f.pack)).toBe(true);
    expect(f.module.exports).toEqual([]);
    expect(
      nativeObjectLookupReservationInventory(f.tx, f.pack).functions.every((token, i) =>
        Object.is(token, inventory.functions[i]),
      ),
    ).toBe(true);
  });
  it.each(["layouts", "layoutPlan", "strings", "flatten", "equality", "symbols"] as const)(
    "rejects copied dependency %s before allocation",
    (role) => {
      const f = objectLookupFixture();
      const dependencies = { ...f.dependencies, [role]: { ...f.dependencies[role] } };
      noAllocation(f, () => reserveNativeObjectLookupResources(f.tx, "next", dependencies, f.plan));
    },
  );
  it.each(["layouts", "strings", "flatten", "equality", "symbols"] as const)(
    "rejects foreign-ledger %s before allocation",
    (role) => {
      const f = objectLookupFixture(),
        other = objectLookupFixture();
      const dependencies = { ...f.dependencies, [role]: other.dependencies[role] };
      noAllocation(f, () => reserveNativeObjectLookupResources(f.tx, "next", dependencies, f.plan));
    },
  );
  it("rejects a changed declaration signature before any reservation", () => {
    const f = objectLookupFixture(),
      plan = structuredClone(f.plan);
    const row = plan.declarations[0]!;
    if (row.space !== "function") throw Error("missing positive function declaration");
    (row.signature.results as { kind: string }[])[0] = { kind: "f64" };
    noAllocation(f, () => reserveNativeObjectLookupResources(f.tx, "reads", f.dependencies, plan));
  });
  it("preflights the last owned key before appending the first function", () => {
    const f = objectLookupFixture();
    const plan = declareNativeObjectAccessResources("next", {
      object: "objects:object",
      propEntry: "objects:entry",
      nativeString: "strings:flat",
    });
    f.tx.reserveFunction("next:has", "collision", { params: [], results: [] });
    const lookupPlan = {
      declarations: plan.declarations.slice(0, 5),
      reservationSteps: plan.reservationSteps.slice(0, 5),
    };
    noAllocation(f, () => reserveNativeObjectLookupResources(f.tx, "next", f.dependencies, lookupPlan));
  });
  it("rejects a copied owner and a substituted expected dependency object", () => {
    const f = objectLookupFixture();
    expect(Object.is(requireNativeObjectLookupReservations(f.tx, f.pack, f.dependencies), f.pack)).toBe(true);
    expect(() => requireNativeObjectLookupReservations(f.tx, { ...f.pack }, f.dependencies)).toThrow(
      "foreign or copied",
    );
    expect(() => requireNativeObjectLookupReservations(f.tx, f.pack, { ...f.dependencies })).toThrow(
      "foreign expected",
    );
  });
  it("detects changed retained dependency identities", () => {
    const f = objectLookupFixture(),
      other = objectLookupFixture();
    expect(Object.is(requireNativeObjectLookupReservations(f.tx, f.pack, f.dependencies), f.pack)).toBe(true);
    f.dependencies.symbols = other.symbols;
    expect(() => requireNativeObjectLookupReservations(f.tx, f.pack, f.dependencies)).toThrow("substituted dependency");
  });
  it("refuses incomplete dependencies and externally filled lookup functions", () => {
    const f = objectLookupFixture();
    f.tx.freezeReservations();
    expect(() => fillNativeObjectLookupResources(f.tx, f.pack)).toThrow();
    fillObjectLookupDependencies(f);
    f.tx.fillFunction(f.pack.hash, { locals: [], body: [{ op: "i32.const", value: 0 }] });
    expect(() => requireCompletedNativeObjectLookup(f.tx, f.pack, f.dependencies)).toThrow("missing canonical fill");
    expect(() => fillNativeObjectLookupResources(f.tx, f.pack)).toThrow("duplicate function fill");
    expect(f.tx.state).toBe("failed");
    expect(() => requireCompletedNativeObjectLookup(f.tx, f.pack, f.dependencies)).toThrow(
      "physical index requested in failed",
    );
  });
  it("rejects duplicate canonical fill and changed completed content", () => {
    const f = objectLookupFixture();
    completeObjectLookupFixture(f);
    expect(() => fillNativeObjectLookupResources(f.tx, f.pack)).toThrow("duplicate canonical fill");
    f.pack.has.object.body.push({ op: "nop" });
    expect(() => f.tx.seal()).toThrow(`altered completed function ${f.pack.has.key}`);
  });
});

it("runs the 712 source target under node and keeps the ordinary-object read encoding", () => {
  const source = readFileSync(
    new URL("./fixtures/issue-3518-native-object-access-712.ts.txt", import.meta.url),
    "utf8",
  );
  const context = createContext({});
  runInContext(source.replace("export function", "function") + "\nthis.actual = run();", context);
  expect(context.actual).toBe(712);
  expect(ORDINARY_OBJECT_READ_ENCODING).toEqual({ accessor: 8, tombstone: 128, nullPrototype: 128 });
  expect(ORDINARY_OBJECT_READ_STATUS).toEqual({ absent: 0, present: 1, needsImplicitPrototype: 2 });
});
