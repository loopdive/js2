// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CurrentPreparedIrAsyncRuntime,
  PreparedIrAsyncRuntime,
  PreparedIrAsyncRuntimeInput,
} from "../src/ir/runtime/contracts/prepared.js";
import * as oldAsync from "../src/ir/async-runtime-providers.js";
import * as oldManifest from "../src/ir/runtime-manifest.js";
import {
  asAsyncStateId,
  assertPreparedIrAsyncRuntimeCurrent,
  canonicalPromiseAbi,
  createIrAsyncPlan,
  createPreparedIrAsyncRuntime,
} from "../src/ir/async-plan.js";
import { asValueId, irVal } from "../src/ir/core/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

afterEach(async () => {
  // Yield between synchronous source proofs so Vitest can process task-update RPCs.
  await setImmediate();
});

const identities = createTestIrFunctionIdentityFactory("runtime-data-contract-seam");
function authenticatedFixture() {
  const identity = identities.next("resolveNumber"),
    value = asValueId(0),
    f64 = irVal({ kind: "f64" });
  const plan = createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: identity.unitId,
    kind: "async-function",
    abi: canonicalPromiseAbi(f64),
    entry: asAsyncStateId(0),
    params: [{ value, type: f64 }],
    values: [{ value, type: f64 }],
    spills: [],
    handlers: [],
    states: [{ id: asAsyncStateId(0), body: [], terminator: { kind: "resolve", value } }],
    runtimeIntents: oldAsync.ASYNC_RUNTIME_FEATURES,
  });
  const builder = new oldManifest.RuntimeManifestBuilder({ target: "standalone", backend: "wasmgc" });
  for (const feature of plan.runtimeIntents) builder.requestFeature(feature);
  const manifest = builder.freeze();
  const providers = Object.freeze(
    manifest.providers.filter((provider) => plan.runtimeIntents.some((intent) => intent === provider.feature)),
  );
  const input: PreparedIrAsyncRuntimeInput = {
    kind: "standalone-native-wasmgc",
    plan,
    manifest,
    providers,
    backendRequirements: oldManifest.projectRuntimeBackendRequirements(providers),
    states: plan.states,
    adapters: Object.freeze([] as const),
  };
  const runtime: CurrentPreparedIrAsyncRuntime = createPreparedIrAsyncRuntime(input);
  const current = (attachment: PreparedIrAsyncRuntime = runtime) =>
    assertPreparedIrAsyncRuntimeCurrent(identity.unitId, identity.name, plan, attachment);
  return { identity, plan, manifest, providers, input, runtime, current };
}

describe("#3518 canonical runtime data-contract seam", () => {
  it("retains failed-authentication rollback without publishing a second authority", () => {
    const { input } = authenticatedFixture();
    const plan = createIrAsyncPlan(input.plan);
    const valid: PreparedIrAsyncRuntimeInput = { ...input, plan };
    expect(() => createPreparedIrAsyncRuntime({ ...valid, providers: Object.freeze([]) })).toThrow(/exact providers/);
    const runtime = createPreparedIrAsyncRuntime(valid);
    expect(assertPreparedIrAsyncRuntimeCurrent(plan.ownerUnitId, "rollback", plan, runtime)).toBe(runtime);
    expect(() => createPreparedIrAsyncRuntime({ ...valid, manifest: Object.freeze({ ...valid.manifest }) })).toThrow(
      /already attached to another frozen manifest/,
    );
  });
});
