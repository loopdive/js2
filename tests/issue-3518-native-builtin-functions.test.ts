// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import {
  builtinFunctionFixture,
  builtinRequirements,
  completeBuiltinFunctionFixture,
  fillDescriptorDependencies,
} from "./helpers/native-builtin-functions.js";
import {
  declareNativeBuiltinFunctionResources,
  reserveNativeBuiltinFunctionResources,
  fillNativeBuiltinFunctionResources,
  requireNativeBuiltinFunctionReservations,
  requireCompletedNativeBuiltinFunctionKernel,
  nativeBuiltinFunctionSingletonBinding,
  nativeBuiltinFunctionSingletonBindings,
  nativeBuiltinFunctionReservationInventory,
} from "../src/backend/wasmgc/resources/native-builtin-functions.js";
import { requireNativeBuiltinFunctionRequests } from "../src/backend/wasmgc/resources/native-builtin-function-requests.js";
import {
  declareNativeArgumentVectorResources,
  reserveNativeArgumentVectorResources,
} from "../src/backend/wasmgc/resources/native-argument-vectors.js";
import { requireNativeSourceClosureTypes } from "../src/backend/wasmgc/resources/native-source-closures.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { NativeBuiltinFunctionRequirements } from "../src/backend/wasmgc/resources/native-builtin-function-requests.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";
import { GETTER_SOURCE } from "./helpers/native-descriptor-fixture.js";
import * as captureLayouts from "../src/runtime/wasmgc/values/closure-capture-layouts.js";
import {
  buildArgumentVectorNewBody,
  buildArgumentVectorPushLocals,
  buildArgumentVectorPushBody,
} from "../src/runtime/wasmgc/values/argument-vector-bodies.js";
import { fillNativeObjectDescriptorResources } from "../src/backend/wasmgc/resources/native-object-descriptors.js";

const population = (f: ReturnType<typeof builtinFunctionFixture>) => [
  f.module.types.length,
  f.module.functions.length,
  f.module.globals.length,
  f.module.tags.length,
];
// Yield after synchronous owner checks so Vitest can acknowledge worker reports.
afterEach(async () => await setImmediate());

describe("review regression controls for native builtin dependencies", () => {
  it.each(["new-body", "new-locals", "push-body", "push-locals"] as const)(
    "refuses externally filled argument-vector %s before filling its kernel",
    (role) => {
      const f = builtinFunctionFixture(),
        p = f.kernel!,
        v = f.argumentsPack;
      f.tx.freezeReservations();
      fillDescriptorDependencies(f);
      fillNativeObjectDescriptorResources(f.tx, f.pack, p.exception);
      const extra = { name: "unowned", type: { kind: "i32" as const } };
      f.tx.fillFunction(v.newVector, {
        locals: role === "new-locals" ? [extra] : [],
        body: role === "new-body" ? [{ op: "ref.null.extern" }] : buildArgumentVectorNewBody(v.layout),
      });
      f.tx.fillFunction(v.push, {
        locals: [...buildArgumentVectorPushLocals(v.layout), ...(role === "push-locals" ? [extra] : [])],
        body: role === "push-body" ? [] : buildArgumentVectorPushBody(v.layout),
      });
      expect(() => fillNativeBuiltinFunctionResources(f.tx, p)).toThrow(
        "native builtin functions: noncanonical argument-vector " +
          (role.startsWith("new") ? "new" : "push") +
          " definition",
      );
      expect(p.globals.state.object.init).toEqual([]);
      expect(p.entries[0]!.algorithm.object.body).toEqual([]);
    },
  );
});
describe("native builtin issuer authentication", () => {
  it("calls the matched algorithm directly and keeps independent wrapper checks", () => {
    const f = builtinFunctionFixture(),
      p = f.kernel!;
    completeBuiltinFunctionFixture(f);
    const match = { op: "call", funcIdx: p.functions.match.handle };
    const body = p.functions.callVector.object.body;
    expect(body[1]).toEqual(match);
    const arms = body.filter((i) => i.op === "if");
    expect(arms.map((i) => i.then)).toEqual(
      p.entries.map((entry) => [
        { op: "local.get", index: 1 },
        { op: "local.get", index: 2 },
        { op: "call", funcIdx: entry.algorithm.handle },
        { op: "return" },
      ]),
    );
    for (const entry of p.entries) expect(entry.lifted.object.body).toContainEqual(match);
  });
  it("admits genuine immutable captures and refuses a future mutable-capture provider", () => {
    const policy = {
      backend: "wasmgc",
      target: "standalone",
      numberBoundary: { box: "unsupported", unbox: "native" },
      stringConst: { storage: "native" },
    } as const;
    const prepared = prepareWholeIrProgram({
      ...sourceInput({
        "./entry.ts":
          GETTER_SOURCE +
          `
        export function capture(seed: number) {
          const saved = seed * 2;
          return function nested(value: number): number { return saved + value; };
        }`,
      }),
      policy,
      runtimePolicies: [policy],
      nativeStringValueProjection: "standalone-native",
    });
    if (prepared.kind !== "prepared") throw Error(JSON.stringify(prepared));
    const selected = { program: prepared.program, projection: prepared.program.runtime[0]! };
    const positive = builtinFunctionFixture(false, false, selected);
    const captures = positive.source.types.shapes.filter(
      (row) => row.type.object.kind === "struct" && row.type.object.fields.length > 3,
    );
    expect(captures.length).toBeGreaterThan(0);
    expect(requireNativeSourceClosureTypes(positive.tx, positive.source.types, positive.sourceRequirements)).toBe(
      positive.source.types,
    );
    for (const row of captures) {
      if (row.type.object.kind !== "struct") throw Error("missing issued source capture");
      expect(row.type.object.fields.slice(3).every((field) => !field.mutable)).toBe(true);
    }
    // Fault injection changes the actual pure layout provider, never the source
    // requirement plan. A future mutable capture cannot silently widen admission.
    const original = captureLayouts.createClosureCaptureType;
    const unsafe = vi.spyOn(captureLayouts, "createClosureCaptureType").mockImplementation((...args) => {
      const shape = original(...args);
      shape.fields[3]!.mutable = true;
      return shape;
    });
    try {
      expect(() => builtinFunctionFixture(false, false, selected)).toThrow(
        "source capture layout may overlap the mutable builtin metadata family",
      );
    } finally {
      unsafe.mockRestore();
    }
    expect(requireNativeSourceClosureTypes(positive.tx, positive.source.types, positive.sourceRequirements)).toBe(
      positive.source.types,
    );
  });
  it("rejects copied packs, foreign ledgers, wrong dependencies and aliases", () => {
    const f = builtinFunctionFixture(),
      p = f.kernel!;
    expect(requireNativeBuiltinFunctionReservations(f.tx, p, f.kernelDependencies)).toBe(p);
    expect(() => requireNativeBuiltinFunctionReservations(f.tx, { ...p }, f.kernelDependencies)).toThrow(/copied/);
    expect(() =>
      requireNativeBuiltinFunctionReservations(
        new PhysicalModuleReservations(createEmptyModule()),
        p,
        f.kernelDependencies,
      ),
    ).toThrow(/foreign/);
    expect(() => requireNativeBuiltinFunctionReservations(f.tx, p, { ...f.kernelDependencies })).toThrow(
      /foreign expected/,
    );
    expect(() => requireNativeBuiltinFunctionRequests(f.tx, { ...f.requests })).toThrow(/copied/);
    expect(() => nativeBuiltinFunctionSingletonBinding(f.tx, p, "unknown")).toThrow(/unknown/);
    expect(() => nativeBuiltinFunctionSingletonBindings(f.tx, { ...p })).toThrow(/copied/);
    expect(() => requireNativeSourceClosureTypes(f.tx, { ...f.source.types }, f.sourceRequirements)).toThrow(/copied/);
  });
  it("refuses a late resource collision before reserving a partial kernel", () => {
    const probe = builtinFunctionFixture();
    const last = nativeBuiltinFunctionReservationInventory(probe.tx, probe.kernel!).keys.at(-1)!;
    const f = builtinFunctionFixture(false, false);
    f.tx.reserveFunction(last, "collision", { params: [], results: [] });
    const before = population(f);
    expect(() => reserveNativeBuiltinFunctionResources(f.tx, f.kernelDependencies)).toThrow(/key|duplicate|collision/);
    expect(population(f)).toEqual(before);
  });
  it("rejects stale requirements and forged closure inputs without allocating", () => {
    const f = builtinFunctionFixture(false, false),
      before = population(f);
    expect(() =>
      reserveNativeBuiltinFunctionResources(f.tx, {
        ...f.kernelDependencies,
        closures: { ...f.closures },
      }),
    ).toThrow(/copied|foreign/);
    expect(() =>
      reserveNativeBuiltinFunctionResources(f.tx, {
        ...f.kernelDependencies,
        closurePlan: { ...f.closurePlan, requirements: { ...f.closurePlan.requirements, requests: [] } },
      }),
    ).toThrow(/plan|declaration|changed|mismatch/);
    (f.requirements as { key: string }).key += ":stale";
    expect(() => requireNativeBuiltinFunctionRequests(f.tx, f.requests)).toThrow("stale builtin requirements");
    expect(() => requireNativeSourceClosureTypes(f.tx, f.source.types, f.sourceRequirements)).toThrow(
      "stale builtin requirements",
    );
    expect(population(f)).toEqual(before);
  });
  it("does not certify externally filled bodies or singleton globals", () => {
    const f = builtinFunctionFixture(),
      p = f.kernel!;
    f.tx.freezeReservations();
    f.tx.fillFunction(p.entries[0]!.algorithm, { locals: [], body: [{ op: "ref.null.extern" }] });
    f.tx.fillGlobal(p.entries[0]!.singleton, [{ op: "ref.null", typeIdx: p.entries[0]!.type.typeIndex }]);
    expect(() => requireCompletedNativeBuiltinFunctionKernel(f.tx, p, f.kernelDependencies)).toThrow(
      "missing canonical builtin fill",
    );
    expect(() => f.tx.fillFunction(p.entries[0]!.algorithm, { locals: [], body: [] })).toThrow(
      "duplicate function fill builtins:function-prototype:algorithm",
    );
  });
  it.each(["signature", "layout", "singleton"] as const)("detects a changed reserved %s", (role) => {
    const f = builtinFunctionFixture(),
      p = f.kernel!,
      entry = p.entries[0]!;
    f.tx.freezeReservations();
    if (role === "signature") entry.lifted.object.typeIdx = entry.getter.object.typeIdx;
    if (role === "layout") {
      if (entry.type.object.kind !== "struct") throw Error("missing subtype");
      entry.type.object.fields[6]!.mutable = true;
    }
    if (role === "singleton") entry.singleton.object.type = { kind: "externref" };
    expect(() => f.tx.seal()).toThrow(/altered|changed/);
  });
  it("refuses invalid names, lengths, bodies, aliases and coercion callbacks without allocation", () => {
    const f = builtinFunctionFixture(false, false),
      before = population(f);
    let invoked = 0;
    const badKey = {
      toString() {
        invoked++;
        return "bad";
      },
    };
    for (const change of [
      { initialLength: Infinity },
      { initialName: { symbol: "x" } },
      { behavior: "observer" },
      { constructible: true },
      { aliases: ["duplicate", "duplicate"] },
    ]) {
      const requirement = builtinRequirements();
      const mutated = {
        ...requirement,
        intrinsics: [{ ...requirement.intrinsics[0]!, ...change }, requirement.intrinsics[1]!],
      } as NativeBuiltinFunctionRequirements;
      expect(() => declareNativeBuiltinFunctionResources(f.tx, mutated, f.requestDependencies)).toThrow();
    }
    expect(() =>
      declareNativeBuiltinFunctionResources(
        f.tx,
        { ...builtinRequirements(), key: badKey } as unknown as NativeBuiltinFunctionRequirements,
        f.requestDependencies,
      ),
    ).toThrow();
    expect(invoked).toBe(0);
    expect(population(f)).toEqual(before);
  });
  it("pins enumerable vector roles and rejects hidden replacements and accessor inputs", () => {
    const f = builtinFunctionFixture(false, false);
    const otherPlan = declareNativeArgumentVectorResources(
      { key: "other-arguments" },
      { vectorBaseKey: f.argumentsPack.vectorBase.key },
    );
    const other = reserveNativeArgumentVectorResources(
      f.tx,
      { key: "other-arguments" },
      { vectorBase: f.argumentsPack.vectorBase },
      otherPlan,
    );
    expect(requireNativeBuiltinFunctionRequests(f.tx, f.requests)).toBe(f.requests);
    const hidden = { strings: f.strings };
    Object.defineProperties(hidden, {
      arguments: { value: f.argumentsPack, writable: true },
      argumentPlan: { value: f.argumentPlan, writable: true },
    });
    expect(() =>
      declareNativeBuiltinFunctionResources(f.tx, builtinRequirements(), hidden as typeof f.requestDependencies),
    ).toThrow(/non-data/);
    Object.defineProperties(hidden, { arguments: { value: other }, argumentPlan: { value: otherPlan } });
    expect(() =>
      declareNativeBuiltinFunctionResources(f.tx, builtinRequirements(), hidden as typeof f.requestDependencies),
    ).toThrow(/non-data/);
    let read = 0;
    const getter = {
      ...f.requestDependencies,
      get arguments() {
        read++;
        return other;
      },
    };
    expect(() => declareNativeBuiltinFunctionResources(f.tx, builtinRequirements(), getter)).toThrow(/non-data/);
    expect(read).toBe(0);
    f.requestDependencies.arguments = other;
    f.requestDependencies.argumentPlan = otherPlan;
    expect(() => requireNativeBuiltinFunctionRequests(f.tx, f.requests)).toThrow(/identities/);
    expect(() => requireNativeSourceClosureTypes(f.tx, f.source.types, f.sourceRequirements)).toThrow(/identities/);
  });
  it.each(["body", "global", "layout"] as const)(
    "requires canonical completion and detects post-fill %s mutation",
    (role) => {
      const f = builtinFunctionFixture(),
        p = f.kernel!;
      expect(() => requireCompletedNativeBuiltinFunctionKernel(f.tx, p, f.kernelDependencies)).toThrow(/canonical/);
      completeBuiltinFunctionFixture(f);
      expect(requireCompletedNativeBuiltinFunctionKernel(f.tx, p, f.kernelDependencies)).toBe(p);
      expect(() => fillNativeBuiltinFunctionResources(f.tx, p)).toThrow(/duplicate/);
      if (role === "body") {
        p.entries[0]!.algorithm.object.body.push({ op: "nop" });
        expect(() => f.tx.seal()).toThrow(
          "physical module reservations: altered completed function builtins:function-prototype:algorithm",
        );
      } else if (role === "global") {
        p.entries[0]!.singleton.object.init.push({ op: "nop" });
        expect(() => f.tx.seal()).toThrow(
          "physical module reservations: altered completed global builtins:function-prototype:singleton",
        );
      } else {
        const shape = p.entries[0]!.type.object;
        if (shape.kind !== "struct") throw Error("missing authentic builtin layout");
        shape.fields[6]!.mutable = true;
        expect(() => f.tx.seal()).toThrow(
          /physical module reservations: altered (type descriptor builtins:function-prototype:type|reserved type definition\/signature)/,
        );
      }
    },
  );
});
