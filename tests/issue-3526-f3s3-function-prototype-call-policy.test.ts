// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #3526 F3-S3 — the ES5 `%Function.prototype%` CALL seam under frozen manifest
// authority.
//
// Before this slice the resolver arm read LIVE mode (`ctx.standalone`,
// `ctx.wasi`) at every call to decide whether the seam had a target. This suite
// pins the migrated contract: the truth table is resolved into a
// `functionPrototypeCall` policy BEFORE the freeze, the frozen manifest carries
// the provider row, and the resolver arm projects that decided value.
//
// Three measured facts shape the design and are asserted here rather than
// assumed:
//
//  1. The seam has ONE admitting arm. `%Function.prototype%.[[Call]]` on a
//     JS-host lane is not this seam's business — the host object is real there
//     and is reached by ordinary member access — so there is no `host` sibling
//     to select against, and `unsupported` is an absence rather than a second
//     spelling.
//  2. The policy's table is NOT the helper-minting table.
//     `ensureFunctionPrototypeCallHelper` mints under the wider
//     `standalone || wasi` because the LEGACY direct-AST path emits this call on
//     WASI too. Measured: the WASI cell carries `__function_prototype_call` in
//     its module while its IR unit is refused. Support may therefore never be
//     inferred from helper presence.
//  3. The resolver arm's refusal is UNREACHABLE in production, because the
//     selector's `standalone-function-prototype-call` backend capability
//     refuses the shape one stage earlier, at Phase-1 SELECT. That is why the
//     preregister admission is an invariant backstop, and why this migration
//     moves no bytes.
import { describe, expect, it } from "vitest";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { asBlockId, type IrFunction } from "../src/ir/nodes.js";
import {
  FUNCTION_PROTOTYPE_CALL_POLICY_DISABLED,
  FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURES,
  FUNCTION_PROTOTYPE_CALL_RUNTIME_PROVIDER_IDS,
  HOST_CALLBACK_WRAP_RUNTIME_PROVIDER_IDS,
  RuntimeManifestBuilder,
  RuntimeManifestInvariantError,
  type FunctionPrototypeCallPolicy,
  type RuntimeManifestPolicy,
  type RuntimeTarget,
} from "../src/ir/runtime-manifest.js";
import { FUNCTION_PROTOTYPE_CALL_HELPER } from "../src/ir/runtime-symbols.js";
import { bothAnswers } from "./helpers/both-answers.js";

const FEATURE = FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURES[0];
const NATIVE: FunctionPrototypeCallPolicy = { call: "native" };

/** A body-free unit; the seam's demand is a scan result, passed explicitly. */
function emptyFunction(): IrFunction {
  return {
    name: "main",
    params: [],
    paramTypes: [],
    resultTypes: [],
    blocks: [
      { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs: [], terminator: { kind: "return", values: [] } },
    ],
    exported: false,
    valueCount: 0,
    funcKind: "function",
  } as unknown as IrFunction;
}

function policy(target: RuntimeTarget, functionPrototypeCall?: FunctionPrototypeCallPolicy): RuntimeManifestPolicy {
  return { target, backend: "wasmgc", ...(functionPrototypeCall ? { functionPrototypeCall } : {}) };
}

function prepare(target: RuntimeTarget, functionPrototypeCall: FunctionPrototypeCallPolicy, demand = true) {
  return prepareIrRuntimeManifest({
    functions: [emptyFunction()],
    sourceFile: "/repo/function-prototype-call.ts",
    policy: policy(target, functionPrototypeCall),
    functionPrototypeCallDemand: demand,
  });
}

// --------------------------------------------------------------------------
// (a) the frozen manifest carries the row, and only where the policy admits
// --------------------------------------------------------------------------
describe("#3526 F3-S3 functionPrototypeCall policy and provider row", () => {
  it("defaults to a frozen disabled policy and publishes it resolved on the frozen manifest", () => {
    expect(Object.isFrozen(FUNCTION_PROTOTYPE_CALL_POLICY_DISABLED)).toBe(true);
    expect(FUNCTION_PROTOTYPE_CALL_POLICY_DISABLED).toEqual({ call: "unsupported" });
    const frozen = new RuntimeManifestBuilder(policy("host")).freeze();
    expect(frozen.policy.functionPrototypeCall).toEqual(FUNCTION_PROTOTYPE_CALL_POLICY_DISABLED);
    expect(Object.isFrozen(frozen.policy.functionPrototypeCall)).toBe(true);
  });

  it("is a SIBLING of the F3-S1 maker policy, not a widening of it", () => {
    // The maker keeps its two arms; this seam has exactly one. If the two ever
    // merge, a native dispatch licence becomes able to answer a call seam that
    // has no host crossing at all.
    expect([...HOST_CALLBACK_WRAP_RUNTIME_PROVIDER_IDS]).toEqual(["host.callback.wrap", "native.callback.dispatch"]);
    expect([...FUNCTION_PROTOTYPE_CALL_RUNTIME_PROVIDER_IDS]).toEqual(["native.js.function.prototype.call"]);
    expect(FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURES).toEqual(["js.function.prototype.call"]);
  });

  it("a standalone adapter carries the native.js.function.prototype.call row", () => {
    const prepared = prepare("standalone", NATIVE);
    const provider = prepared?.manifest.providers.find((candidate) => candidate.feature === FEATURE);
    expect(provider?.id).toBe("native.js.function.prototype.call");
    expect(provider?.implementation).toEqual({
      kind: "runtime-callable",
      symbol: FUNCTION_PROTOTYPE_CALL_HELPER,
    });
    // The native arm acquires no host capability: this seam must not pull any
    // import into the manifest's capability closure.
    expect(provider?.hostCapabilities).toEqual([]);
  });

  it("host and wasi adapters carry no row, because the projection resolves them unsupported", () => {
    // Both are `unsupported` under `integrationFunctionPrototypeCallPolicy`, so
    // no demand is ever requested for them and the manifest stays clean.
    for (const target of ["host", "wasi"] as const) {
      expect(prepare(target, FUNCTION_PROTOTYPE_CALL_POLICY_DISABLED, false)).toBeUndefined();
    }
  });

  it("an unsupported policy WITH demand is a typed provider-target-unavailable naming the policy", () => {
    let caught: unknown;
    try {
      prepare("standalone", FUNCTION_PROTOTYPE_CALL_POLICY_DISABLED);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RuntimeManifestInvariantError);
    expect((caught as RuntimeManifestInvariantError).code).toBe("provider-target-unavailable");
    expect((caught as Error).message).toContain(FEATURE);
    expect((caught as Error).message).toContain("call=unsupported");
  });
});

// --------------------------------------------------------------------------
// (b) census guard — the outcome table must not move, in any cell
// --------------------------------------------------------------------------
//
const FIXTURE = `
export function callsFunctionPrototype(): number {
  Function.prototype();
  Function.prototype(1, 2);
  return 0;
}
`;

it("runs calls of Function.prototype", async () => {
  expect(await bothAnswers(FIXTURE, "callsFunctionPrototype")).toEqual({ js2: 0, node: 0 });
});
