// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #3526 F1-S3 — the generator `return <number>` boxing seam under frozen
// manifest authority.
//
// Before this slice `attachIrGeneratorSupport` pinned `__box_number` by
// spelling a runtime symbol at the seam and choosing it by value-type
// presence, outside the frozen manifest. This suite pins the migrated
// contract: a resolved `generatorNumberBox` policy picks a provider, the
// frozen manifest carries the row, and the attachment consumes THAT provider's
// physical symbol rather than one written at the seam.
//
// Two measured facts shape the design and are asserted here rather than
// assumed:
//
//  1. The seam's truth table is WIDER than `numberBoundary`'s. This boxing is
//     performed natively on the GC native-strings lane, whereas
//     `numberBoundary.box` is host-only by design (F1-S1 deliberately excluded
//     a native member so helper presence could not widen it). The two policies
//     name the same physical symbol and must stay separate.
//  2. The attached reference must stay `runtime`-bound. Generator providers
//     are observed through `resolveAndObserveCallableProvider`, which admits
//     only `runtime` and `intrinsic` bindings; attaching the host arm's
//     canonical `env.__box_number` IMPORT reference instead fails every
//     generator owner with `unexpected-internal-throw` on both host lanes
//     (measured before implementation). The manifest therefore decides WHICH
//     symbol answers the seam, and the seam binds that symbol the only way its
//     observation path accepts.
import { describe, expect, it } from "vitest";
import { irRuntimeFuncRef } from "../src/ir/callable-bindings.js";
import { irGeneratorSetReturnNeedsBoxing } from "../src/ir/runtime/generator-support.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import { asBlockId, asValueId, irVal, type IrFunction, type IrInstr, type IrType } from "../src/ir/nodes.js";
import {
  GENERATOR_NUMBER_BOX_POLICY_DISABLED,
  GENERATOR_NUMBER_BOX_RUNTIME_FEATURES,
  GENERATOR_NUMBER_BOX_RUNTIME_PROVIDER_IDS,
  NUMBER_BOUNDARY_RUNTIME_PROVIDER_IDS,
  RuntimeManifestBuilder,
  RuntimeManifestInvariantError,
  type GeneratorNumberBoxPolicy,
  type RuntimeManifestPolicy,
} from "../src/ir/runtime-manifest.js";
import { resolveRuntimeHostCapabilityRecord } from "../src/ir/runtime-host-capabilities.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-3526-generator-number-box");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const EXTERNREF = irVal({ kind: "externref" });
const FEATURE = GENERATOR_NUMBER_BOX_RUNTIME_FEATURES[0];

const HOST: GeneratorNumberBoxPolicy = { box: "host" };
const NATIVE: GeneratorNumberBoxPolicy = { box: "native" };

/** One hand-built generator owner whose `return` stashes a `type`d value. */
function generatorFunction(name: string, type: IrType, wrap: "flat" | "nested" = "flat"): IrFunction {
  const setReturn: IrInstr = { kind: "gen.setReturn", value: asValueId(0), result: null, resultType: null };
  const instrs: readonly IrInstr[] =
    wrap === "flat"
      ? [setReturn]
      : [
          {
            kind: "if.stmt",
            cond: asValueId(1),
            then: [setReturn],
            else: [],
            result: null,
            resultType: null,
          } as unknown as IrInstr,
        ];
  return {
    unitId: identities.next(name).unitId,
    name,
    params: [
      { name: "value", type, value: asValueId(0) },
      { name: "flag", type: I32, value: asValueId(1) },
    ],
    resultTypes: [],
    blocks: [
      { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs, terminator: { kind: "return", values: [] } },
    ],
    exported: false,
    valueCount: 2,
    funcKind: "generator",
  } as unknown as IrFunction;
}

function policy(generatorNumberBox?: GeneratorNumberBoxPolicy): RuntimeManifestPolicy {
  return { target: "host", backend: "wasmgc", ...(generatorNumberBox ? { generatorNumberBox } : {}) };
}

function prepare(generatorNumberBox: GeneratorNumberBoxPolicy, demand = true) {
  const prepared = prepareIrRuntimeManifest({
    functions: [generatorFunction("g", F64)],
    sourceFile: "/repo/generator-number-box.ts",
    policy: policy(generatorNumberBox),
    generatorNumberBoxDemand: demand,
  });
  return prepared;
}

describe("#3526 F1-S3 generator-number-box policy and providers", () => {
  it("defaults to a frozen disabled policy and publishes it resolved on the frozen manifest", () => {
    expect(Object.isFrozen(GENERATOR_NUMBER_BOX_POLICY_DISABLED)).toBe(true);
    expect(GENERATOR_NUMBER_BOX_POLICY_DISABLED).toEqual({ box: "unsupported" });
    const frozen = new RuntimeManifestBuilder(policy()).freeze();
    expect(frozen.policy.generatorNumberBox).toEqual(GENERATOR_NUMBER_BOX_POLICY_DISABLED);
    expect(Object.isFrozen(frozen.policy.generatorNumberBox)).toBe(true);
  });

  it("is a SIBLING of the number boundary, not a widening of it", () => {
    // The two policies stay separate catalogues: the generator seam has its own
    // provider ids and feature. (#6979 S7-f) The number box arm gained its own
    // native member since this was written (`native.js.number.box`,
    // cb64af7b03), so the pin lists it; the sibling invariant is that neither
    // catalogue names the other's ids.
    expect([...NUMBER_BOUNDARY_RUNTIME_PROVIDER_IDS]).toEqual([
      "host.js.number.box",
      "native.js.number.box",
      "host.js.number.unbox",
      "native.js.number.unbox",
    ]);
    for (const id of GENERATOR_NUMBER_BOX_RUNTIME_PROVIDER_IDS) {
      expect(NUMBER_BOUNDARY_RUNTIME_PROVIDER_IDS as readonly string[]).not.toContain(id);
    }
    expect([...GENERATOR_NUMBER_BOX_RUNTIME_PROVIDER_IDS]).toEqual([
      "host.js.generator.number-box",
      "native.js.generator.number-box",
    ]);
    expect(GENERATOR_NUMBER_BOX_RUNTIME_FEATURES).toEqual(["js.generator.number-box"]);
  });

  it("host policy selects the host-callable provider on the central number.box capability", () => {
    const prepared = prepare(HOST);
    const provider = prepared?.manifest.providers.find((candidate) => candidate.feature === FEATURE);
    expect(provider?.id).toBe("host.js.generator.number-box");
    expect(provider?.implementation).toEqual({ kind: "host-callable", capability: "number.box" });
    const record = resolveRuntimeHostCapabilityRecord(prepared!.manifest.hostCapabilityRecords, "number.box");
    expect([record.module, record.field]).toEqual(["env", "__box_number"]);
  });

  it("native policy selects the runtime-callable provider on the union-native symbol", () => {
    const prepared = prepare(NATIVE);
    const provider = prepared?.manifest.providers.find((candidate) => candidate.feature === FEATURE);
    expect(provider?.id).toBe("native.js.generator.number-box");
    expect(provider?.implementation).toEqual({ kind: "runtime-callable", symbol: "__box_number" });
    // No host capability is acquired on this arm — the native lane must not
    // pull `env.__box_number` into the manifest's capability closure.
    expect(prepared!.manifest.hostCapabilityRecords.map((entry) => entry.capability)).not.toContain("number.box");
  });

  it("an unsupported policy with demand is a typed provider-target-unavailable naming the policy", () => {
    let caught: unknown;
    try {
      prepare(GENERATOR_NUMBER_BOX_POLICY_DISABLED);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RuntimeManifestInvariantError);
    expect((caught as RuntimeManifestInvariantError).code).toBe("provider-target-unavailable");
    expect((caught as Error).message).toContain(FEATURE);
    expect((caught as Error).message).toContain("box=unsupported");
  });

  it("no demand means no row — an unsupported policy freezes cleanly", () => {
    expect(prepare(GENERATOR_NUMBER_BOX_POLICY_DISABLED, false)).toBeUndefined();
  });
});

describe("#3526 F1-S3 freeze scan and attachment classify ONE population", () => {
  it("keeps the boxing predicate exactly the f64/i32 pair", () => {
    expect(irGeneratorSetReturnNeedsBoxing(F64)).toBe(true);
    expect(irGeneratorSetReturnNeedsBoxing(I32)).toBe(true);
    expect(irGeneratorSetReturnNeedsBoxing(EXTERNREF)).toBe(false);
    expect(irGeneratorSetReturnNeedsBoxing(undefined)).toBe(false);
  });
});

describe("#3526 F1-S3 lowering has no second authority", () => {
  it("refuses to lower a numeric stash whose boxing provider was never attached", () => {
    const resolver: IrLowerResolver = {
      resolveFunc: () => 0,
      resolveGlobal: () => 0,
      resolveType: () => 0,
    } as unknown as IrLowerResolver;
    // (#3526 F1-S4) The `gen.setReturn` PROVIDER is attached here so this test
    // keeps isolating the BOXING authority. F1-S4 retired the `?? __gen_set_return`
    // fallback this arm used to fall through, so an entirely unattached instr now
    // fails on the seam provider first — a different assertion, pinned separately
    // in the F1-S4 suite.
    const base = generatorFunction("unattached", F64);
    const block = base.blocks[0]!;
    const fn = {
      ...base,
      blocks: [
        {
          ...block,
          instrs: block.instrs.map((instr) =>
            instr.kind === "gen.setReturn" ? { ...instr, provider: irRuntimeFuncRef("__gen_set_return") } : instr,
          ),
        },
      ],
      generatorBufferSlot: 0,
      slots: [{ name: "$__gen_buffer", type: EXTERNREF }],
    } as unknown as IrFunction;
    expect(() => lowerIrFunctionToWasm(fn, resolver)).toThrowError(/no prepared boxing provider/);
  });
});

// (#6979 S7-f, #7010) The "end-to-end behavior is unchanged" rows drove an
// exported generator through the eager host buffer and pinned its
// `env.__box_number` return boxing. That buffer is retired (a generator now
// lowers natively or is refused), so neither row has a lane to run on; the
// manifest/attachment contract above is what remains of the seam.
