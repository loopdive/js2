// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import {
  asAsyncStateId,
  assertPreparedIrAsyncRuntimeCurrent,
  canonicalPromiseAbi,
  createIrAsyncPlan,
  type IrAsyncPlan,
} from "../src/ir/async-plan.js";
import {
  ASYNC_HOST_ADAPTERS,
  ASYNC_HOST_CAPABILITY_RECORDS,
  ASYNC_RUNTIME_FEATURES,
} from "../src/ir/async-runtime-providers.js";
import { buildIrUnitInventory, type IrTerminalUnitRecord } from "../src/ir/identity.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { asBlockId, asValueId, irVal, type IrFunction } from "../src/ir/nodes.js";
import { RUNTIME_BACKEND_REQUIREMENTS, RuntimeManifestInvariantError } from "../src/ir/runtime-manifest.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { ts } from "../src/ts-api.js";

const EXTERN = irVal({ kind: "externref" });
const F64 = irVal({ kind: "f64" });

function fixture(suffix = ""): {
  readonly inventory: ReturnType<typeof buildIrUnitInventory>;
  readonly unit: IrTerminalUnitRecord;
} {
  const source = ts.createSourceFile(
    `/repo/async-plan-consumer${suffix}.ts`,
    "export async function fetchUser(p: Promise<number>): Promise<number> { return await p; }",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const inventory = buildIrUnitInventory([source], { entrySource: source });
  const unit = inventory.terminalUnits.find(
    (candidate) => candidate.kind === "top-level-function" && candidate.displayName === "fetchUser",
  );
  if (!unit) throw new Error("missing fetchUser inventory unit");
  return { inventory, unit };
}

function pairFixture(): {
  readonly inventory: ReturnType<typeof buildIrUnitInventory>;
  readonly units: readonly IrTerminalUnitRecord[];
} {
  const source = ts.createSourceFile(
    "/repo/async-plan-consumer-pair.ts",
    [
      "export async function fetchUserA(p: Promise<number>): Promise<number> { return await p; }",
      "export async function fetchUserB(p: Promise<number>): Promise<number> { return await p; }",
    ].join("\n"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const inventory = buildIrUnitInventory([source], { entrySource: source });
  const units = inventory.terminalUnits.filter(
    (candidate) => candidate.kind === "top-level-function" && candidate.displayName.startsWith("fetchUser"),
  );
  if (units.length !== 2) throw new Error("missing paired fetchUser inventory units");
  return { inventory, units };
}

function asyncPlan(unit: IrTerminalUnitRecord, withIntrinsic = false, voidResult = false): IrAsyncPlan {
  const promise = asValueId(0);
  const resumed = asValueId(1);
  const absolute = asValueId(2);
  return createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: unit.id,
    kind: "async-function",
    abi: canonicalPromiseAbi(voidResult ? null : F64),
    entry: asAsyncStateId(0),
    params: [{ value: promise, type: EXTERN }],
    values: [
      { value: promise, type: EXTERN },
      { value: resumed, type: F64 },
      ...(withIntrinsic ? [{ value: absolute, type: F64 }] : []),
    ],
    spills: [],
    states: [
      {
        id: asAsyncStateId(0),
        body: [],
        terminator: {
          kind: "suspend",
          awaited: promise,
          resume: { state: asAsyncStateId(1), value: resumed },
          rejected: { kind: "reject" },
          live: [],
        },
      },
      {
        id: asAsyncStateId(1),
        resume: { value: resumed, type: F64, source: "fulfilled" },
        body: withIntrinsic
          ? [
              {
                kind: "intrinsic",
                id: "math.abs",
                version: 1,
                args: [resumed],
                result: absolute,
                resultType: F64,
              },
            ]
          : [],
        terminator: voidResult ? { kind: "resolve" } : { kind: "resolve", value: withIntrinsic ? absolute : resumed },
      },
    ],
    handlers: [],
    runtimeIntents: voidResult ? [...ASYNC_RUNTIME_FEATURES, "value.undefined"] : ASYNC_RUNTIME_FEATURES,
  });
}

function irFunction(unit: IrTerminalUnitRecord, withIntrinsic = false, voidResult = false): IrFunction {
  const promise = asValueId(0);
  return {
    unitId: unit.id,
    name: unit.displayName,
    params: [{ value: promise, type: EXTERN, name: "p" }],
    resultTypes: [EXTERN],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [],
        terminator: { kind: "return", values: [promise] },
      },
    ],
    exported: true,
    valueCount: 2,
    funcKind: "async",
    asyncPlan: asyncPlan(unit, withIntrinsic, voidResult),
  };
}

function settleOnlyIrFunction(unit: IrTerminalUnitRecord): IrFunction {
  const value = asValueId(0);
  const plan = createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: unit.id,
    kind: "async-function",
    abi: canonicalPromiseAbi(F64),
    entry: asAsyncStateId(0),
    params: [{ value, type: F64 }],
    values: [{ value, type: F64 }],
    spills: [],
    states: [{ id: asAsyncStateId(0), body: [], terminator: { kind: "resolve", value } }],
    handlers: [],
    runtimeIntents: ["promise.capability.create", "promise.settle.fulfill"],
  });
  return {
    ...irFunction(unit),
    params: [{ value, type: F64, name: "value" }],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [],
        terminator: { kind: "unreachable" },
      },
    ],
    valueCount: 1,
    asyncPlan: plan,
  };
}

function prepareForTarget(fn: IrFunction, target: "host" | "standalone") {
  const prepared = prepareIrRuntimeManifest({
    functions: [fn],
    sourceFile: "/repo/async-plan-consumer.ts",
    policy: { target, backend: "wasmgc" },
  });
  if (!prepared) throw new Error("missing async runtime manifest");
  return prepared;
}

function prepare(fn: IrFunction) {
  return prepareForTarget(fn, "host");
}

describe("#4104 IR async plan runtime consumer", () => {
  it("closes a semantic plan to the exact frozen capability records without contaminating semantic edges", () => {
    const { unit } = fixture();
    const prepared = prepare(irFunction(unit));
    const fn = prepared.functions[0]!;

    expect(prepared.manifest.features).toEqual(ASYNC_RUNTIME_FEATURES);
    expect(fn.asyncRuntime?.adapters.map((adapter) => adapter.capability)).toEqual(
      ASYNC_HOST_ADAPTERS.map((adapter) => adapter.capability),
    );
    expect(fn.asyncRuntime?.adapters.map((adapter) => adapter.target.binding)).toEqual(
      ASYNC_HOST_ADAPTERS.map((adapter) => ({ kind: "import", module: adapter.module, field: adapter.field })),
    );
    expect(fn.asyncRuntime?.adapters.map((adapter) => adapter.record)).toEqual(prepared.manifest.hostCapabilityRecords);
    expect(
      fn.asyncRuntime?.adapters.every(
        (adapter, index) => adapter.record === prepared.manifest.hostCapabilityRecords[index],
      ),
    ).toBe(true);
    expect(fn.asyncRuntime?.plan).toBe(fn.asyncPlan);
    expect(fn.asyncRuntime?.manifest).toBe(prepared.manifest);
    expect(fn.asyncRuntime?.providers).toEqual(prepared.manifest.providers);
    expect(
      fn.asyncRuntime?.providers?.every((provider, index) => provider === prepared.manifest.providers[index]),
    ).toBe(true);
    expect(fn.asyncRuntime?.backendRequirements).toEqual([]);
    expect(Object.isFrozen(fn.asyncRuntime)).toBe(true);
    expect(Object.isFrozen(fn.asyncRuntime?.providers)).toBe(true);
    expect(Object.isFrozen(fn.asyncRuntime?.backendRequirements)).toBe(true);
    expect(Object.isFrozen(fn.asyncRuntime?.states)).toBe(true);
    expect(fn.asyncRuntime?.states.every((state) => Object.isFrozen(state))).toBe(true);
    expect(fn.asyncRuntime?.states.every((state) => Object.isFrozen(state.body))).toBe(true);
    expect(Object.isFrozen(fn.asyncRuntime?.adapters)).toBe(true);
    expect(fn.asyncRuntime?.adapters.every((adapter) => Object.isFrozen(adapter))).toBe(true);
    expect(
      fn.asyncRuntime?.providers?.every(
        (provider) =>
          Object.isFrozen(provider) &&
          Object.isFrozen(provider.dependencies) &&
          Object.isFrozen(provider.hostCapabilities) &&
          Object.isFrozen(provider.supportedTargets) &&
          Object.isFrozen(provider.supportedBackends) &&
          Object.isFrozen(provider.implementation),
      ),
    ).toBe(true);
    expect(verifyIrFunction(fn)).toEqual([]);

    const semanticData = JSON.stringify({
      plan: fn.asyncPlan,
      features: prepared.manifest.features,
      providers: prepared.manifest.providers,
      providerComponents: prepared.manifest.providerComponents,
      hostCapabilities: prepared.manifest.hostCapabilities,
    });
    for (const adapter of ASYNC_HOST_ADAPTERS) expect(semanticData).not.toContain(adapter.field);
    expect(JSON.stringify(prepared.manifest.hostCapabilityRecords)).toContain("Promise_resolve");
  });

  it("attaches the optional undefined record only when the semantic plan requests it", () => {
    const { unit } = fixture("-undefined");
    const prepared = prepare(irFunction(unit, false, true));
    const fn = prepared.functions[0]!;

    expect(prepared.manifest.hostCapabilityRecords).toEqual(ASYNC_HOST_CAPABILITY_RECORDS);
    expect(fn.asyncRuntime?.adapters.map((adapter) => adapter.record)).toEqual(ASYNC_HOST_CAPABILITY_RECORDS);
    expect(fn.asyncRuntime?.adapters.at(-1)?.capability).toBe("async.value.undefined");
    expect(fn.asyncRuntime?.backendRequirements).toEqual([]);
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("repeats structurally identical manifest preparation without stale attachment evidence", () => {
    const { unit } = fixture("-repeat-preparation");
    const first = prepare(irFunction(unit));
    const second = prepare(first.functions[0]!);
    expect(second.manifest).toEqual(first.manifest);
    expect(second.functions[0]!.asyncRuntime).toEqual(first.functions[0]!.asyncRuntime);
    expect(() =>
      assertPreparedIrAsyncRuntimeCurrent(
        second.functions[0]!.unitId,
        second.functions[0]!.name,
        second.functions[0]!.asyncPlan,
        second.functions[0]!.asyncRuntime,
      ),
    ).not.toThrow();
  });

  it("keeps semantic plan bodies target-neutral while attaching intrinsic providers to prepared states", () => {
    const { unit } = fixture();
    const prepared = prepare(irFunction(unit, true));
    const fn = prepared.functions[0]!;
    const semantic = fn.asyncPlan!.states[1]!.body[0];
    const lowered = fn.asyncRuntime!.states[1]!.body[0];

    expect(semantic).toMatchObject({ kind: "intrinsic", id: "math.abs" });
    expect(semantic).not.toHaveProperty("provider");
    expect(lowered).toMatchObject({ kind: "intrinsic", id: "math.abs", provider: { kind: "backend-op" } });
    expect(Object.isFrozen(fn.asyncRuntime!.states[1]!.body)).toBe(true);
    expect(Object.isFrozen(lowered)).toBe(true);
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("attaches the standalone native runtime without changing the target-neutral semantic plan", () => {
    const { unit } = fixture("-standalone");
    const sourceFunction = irFunction(unit);
    const sourcePlan = sourceFunction.asyncPlan;
    const host = prepareForTarget(sourceFunction, "host");
    const standalone = prepareForTarget(sourceFunction, "standalone");
    const fn = standalone.functions[0]!;

    // (#3526 F1-S1, F1-S2, F1-S4, F2-S1, F2-S3, F2-S4, F2-S6, F2-S8, F3-S1) The frozen policy always
    // publishes an explicit resolved decision for every value-boundary family;
    // an async-only preparation resolves them all disabled.
    expect(standalone.manifest.policy).toEqual({
      target: "standalone",
      backend: "wasmgc",
      numberBoundary: { box: "unsupported", unbox: "unsupported" },
      booleanBoundary: { box: "unsupported" },
      externIsUndefined: { probe: "unsupported" },
      generatorNumberBox: { box: "unsupported" },
      stringCompare: { compare: "unsupported" },
      stringEq: { eq: "unsupported" },
      stringLen: { len: "unsupported" },
      stringConcat: { concat: "unsupported" },
      stringCharCodeAt: { charCodeAt: "unsupported" },
      stringConcatMany: { batch: "off" },
      stringConst: { storage: "unsupported" },
      hostCallbackWrap: { wrap: "unsupported" },
      functionPrototypeCall: { call: "unsupported" },
    });
    expect(standalone.manifest.features).toEqual(ASYNC_RUNTIME_FEATURES);
    expect(standalone.manifest.hostCapabilities).toEqual([]);
    expect(standalone.manifest.hostCapabilityRecords).toEqual([]);
    expect(standalone.manifest.backendRequirements).toEqual(RUNTIME_BACKEND_REQUIREMENTS.slice(0, 2));
    expect(standalone.manifest.providers.every((provider) => provider.implementation.kind === "native-managed")).toBe(
      true,
    );
    expect(fn.asyncRuntime).toMatchObject({ kind: "standalone-native-wasmgc", adapters: [] });
    expect(fn.asyncRuntime?.providers?.every((provider) => provider.implementation.kind === "native-managed")).toBe(
      true,
    );
    expect(fn.asyncRuntime?.backendRequirements).toEqual(RUNTIME_BACKEND_REQUIREMENTS.slice(0, 2));
    expect(fn.asyncRuntime?.states.every((state) => Object.isFrozen(state.body))).toBe(true);
    expect(fn.asyncRuntime?.states.flatMap((state) => state.body).every((instr) => Object.isFrozen(instr))).toBe(true);
    expect(fn.asyncPlan).toEqual(sourcePlan);
    expect(fn.asyncPlan).toEqual(host.functions[0]!.asyncPlan);
    expect(sourceFunction.asyncRuntime).toBeUndefined();
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("keeps global unions separate from exact per-owner host and native attachments", () => {
    const { units } = pairFixture();
    const hostInputs = [irFunction(units[0]!), settleOnlyIrFunction(units[1]!)];
    const hostForward = prepareIrRuntimeManifest({
      functions: hostInputs,
      sourceFile: "/repo/async-plan-consumer-pair.ts",
      policy: { target: "host", backend: "wasmgc" },
    });
    const hostReverse = prepareIrRuntimeManifest({
      functions: [...hostInputs].reverse(),
      sourceFile: "/repo/async-plan-consumer-pair.ts",
      policy: { target: "host", backend: "wasmgc" },
    });
    if (!hostForward || !hostReverse) throw new Error("missing host pair runtime manifest");
    const ownerView = (functions: readonly IrFunction[]) =>
      functions
        .map((fn) => ({
          name: fn.name,
          providers: fn.asyncRuntime?.providers?.map((provider) => provider.id),
          requirements: fn.asyncRuntime?.backendRequirements,
          adapters: fn.asyncRuntime?.adapters.map((adapter) => adapter.capability),
        }))
        .sort((left, right) => left.name.localeCompare(right.name));
    expect(hostReverse.manifest).toEqual(hostForward.manifest);
    expect(ownerView(hostReverse.functions)).toEqual(ownerView(hostForward.functions));
    expect(hostForward.manifest.hostCapabilityRecords).toEqual(ASYNC_HOST_ADAPTERS);
    expect(hostForward.manifest.backendRequirements).toEqual([]);
    expect(hostForward.functions[0]!.asyncRuntime?.adapters).toHaveLength(7);
    expect(hostForward.functions[1]!.asyncRuntime?.adapters).toHaveLength(3);

    const native = prepareIrRuntimeManifest({
      functions: [irFunction(units[0]!), irFunction(units[1]!, false, true)],
      sourceFile: "/repo/async-plan-consumer-pair.ts",
      policy: { target: "standalone", backend: "wasmgc" },
    });
    if (!native) throw new Error("missing native pair runtime manifest");
    expect(native.manifest.hostCapabilityRecords).toEqual([]);
    expect(native.manifest.backendRequirements).toEqual(RUNTIME_BACKEND_REQUIREMENTS);
    expect(native.functions[0]!.asyncRuntime?.backendRequirements).toEqual(RUNTIME_BACKEND_REQUIREMENTS.slice(0, 2));
    expect(native.functions[1]!.asyncRuntime?.backendRequirements).toEqual(RUNTIME_BACKEND_REQUIREMENTS);
  });

  it("fails closed on owner drift and unavailable target policies", () => {
    const first = fixture();
    const second = fixture("-other");
    const wrongOwner = { ...irFunction(first.unit), asyncPlan: asyncPlan(second.unit) };
    expect(() => prepare(wrongOwner)).toThrow(/owner mismatch/);

    expect(() =>
      prepareIrRuntimeManifest({
        functions: [irFunction(first.unit)],
        sourceFile: "/repo/async-plan-consumer.ts",
        policy: { target: "strict-no-host", backend: "wasmgc" },
      }),
    ).toThrowError(expect.objectContaining<RuntimeManifestInvariantError>({ code: "provider-target-unavailable" }));
  });
});
