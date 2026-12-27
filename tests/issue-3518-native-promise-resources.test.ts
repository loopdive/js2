// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { prepareIrProgramSources } from "../src/ir/prepared-program/program-source.js";
import { captureNativeFamilyRuntimeSupport } from "./helpers/native-family-runtime-support.js";
import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import { sourceInput, typedOptions, requireProgram } from "./helpers/typed-program-fixtures.js";
import { encodeTypedPacket, decodeTypedPacket } from "./helpers/typed-program-transport.mjs";
import { deriveNativePromiseResourcePlan } from "../src/ir/program/native-promise-resources.js";
import { planNativePromiseResources } from "../src/ir/prepared-program/program-physical-plan.js";
import { deriveNativeVectorResourcePlan } from "../src/ir/program/native-vector-resources.js";

const policy = {
  backend: "wasmgc",
  target: "standalone",
  stringConst: { storage: "native" },
  stringConcat: { concat: "native" },
} as const;
const configuration = { hooks: "disabled", unhandledRejections: "disabled" } as const;
const backendOptions = {
  backend: "wasmgc",
  target: "standalone",
  sharedExceptionTag: false,
  utf8Storage: false,
  sourceMap: false,
  moduleName: "native-promise-resources",
} as const;
function prepare(gvnMode: "off" | "on" = "off", replay = false) {
  const text = readFileSync(new URL("../website/playground/examples/js/async.ts", import.meta.url), "utf8");
  const source = prepareIrProgramSources({
    ...sourceInput({ "./entry.ts": text }),
    policy,
    promiseDelayProjection: "standalone-native",
    asyncFamilyProjection: "standalone-native",
  });
  if (source.kind !== "prepared") throw new Error(source.detail);
  const packet = captureNativeFamilyRuntimeSupport(source, policy);
  const input = replay ? decodeTypedPacket(encodeTypedPacket(packet)) : packet;
  const program = requireProgram(
    prepareTypedIrProgram(input, {
      ...typedOptions,
      policy,
      runtimePolicies: [policy],
      controls: { ...typedOptions.controls, gvnMode },
    }),
  );
  const requirements = {
    functions: program.ir.functions,
    selectedFunctions: program.runtime[0]!.prepared.functions,
    derivedUnits: program.derivedUnits,
    abiEntries: program.abi.entries,
    policy,
    providers: program.runtime[0]!.prepared.manifest.providers,
    backend: policy.backend,
    target: policy.target,
  };
  return {
    program,
    requirements,
    plan: planNativePromiseResources(program, backendOptions, program.runtime[0]!, configuration),
    vectorPlan: deriveNativeVectorResourcePlan(requirements),
  };
}
let cached: ReturnType<typeof prepare> | undefined;
const actual = () => (cached ??= prepare());

describe("native Promise resource requirements, not whole-family materialization", () => {
  it("rejects an unsealed program after accepting the genuine complete program", () => {
    const { program, plan } = actual();
    const projection = program.runtime[0]!;
    expect(planNativePromiseResources(program, backendOptions, projection, configuration)).toEqual(plan);
    const unsealed = { ...program, sealed: false } as unknown as typeof program;
    expect(() => planNativePromiseResources(unsealed, backendOptions, projection, configuration)).toThrow(
      "program is not a complete prepared program",
    );
  });
  it("rejects a detached projection after accepting its owning program", () => {
    const { program, plan } = actual();
    const projection = program.runtime[0]!;
    expect(planNativePromiseResources(program, backendOptions, projection, configuration)).toEqual(plan);
    expect(() => planNativePromiseResources(program, backendOptions, { ...projection }, configuration)).toThrow(
      "selected projection does not belong",
    );
  });
  it("rejects a mismatched backend after an accepted positive", () => {
    const { program, plan } = actual();
    const projection = program.runtime[0]!;
    expect(planNativePromiseResources(program, backendOptions, projection, configuration)).toEqual(plan);
    expect(() =>
      planNativePromiseResources(program, { ...backendOptions, backend: "linear" }, projection, configuration),
    ).toThrow("selected projection does not belong");
  });
  for (const mode of ["off", "on"] as const)
    for (const replay of [false, true])
      it(`retains all 16 owners and 33 calls, GVN=${mode}, decoded=${replay}`, () => {
        const { plan, program } = prepare(mode, replay);
        expect(plan.owners).toHaveLength(16);
        expect(plan.owners.flatMap((owner) => owner.calls)).toHaveLength(33);
        expect(plan.owners.map((owner) => owner.unitId)).toEqual(program.ir.functions.map((fn) => fn.unitId));
        expect(plan.dependencies).toContain("finalized-object-closure-inventory");
        expect(plan.dependencies).toContain("canonical-tag-1-undefined");
        expect(plan.dependencies).toContain("type-error-constructor");
        expect(plan.configuration).toEqual(configuration);
        for (const feature of [
          "promise.capability.create",
          "promise.react",
          "value.undefined",
          "promise.number.bridge",
        ])
          expect(plan.providers.some((provider) => provider.feature === feature)).toBe(true);
        expect(plan.selectedOwners.map((owner) => owner.unitId)).toEqual(plan.owners.map((owner) => owner.unitId));
        expect(plan.derivedUnits).toEqual(program.derivedUnits);
        expect(Object.isFrozen(plan)).toBe(true);
        expect(program.allocations.size).toBeGreaterThan(0);
      });
  it("rejects missing explicit configuration", () => {
    const { requirements } = actual();
    expect(() => deriveNativePromiseResourcePlan({ ...requirements, configuration: undefined! })).toThrow(
      "explicit runtime configuration",
    );
  });
  it("accepts the recreated selected plan but rejects a detached attachment plan", () => {
    const { requirements, plan } = actual();
    expect(deriveNativePromiseResourcePlan({ ...requirements, configuration })).toEqual(plan);
    const index = requirements.functions.findIndex((fn) => fn.asyncPlan !== undefined);
    expect(index).toBeGreaterThanOrEqual(0);
    const semantic = requirements.functions[index]!,
      selected = requirements.selectedFunctions[index]!;
    expect(selected.asyncPlan).not.toBe(semantic.asyncPlan);
    expect(selected.asyncPlan).toEqual(semantic.asyncPlan);
    expect(selected.asyncRuntime!.plan).toBe(selected.asyncPlan);
    const selectedFunctions = requirements.selectedFunctions.map((fn, i) =>
      i === index ? { ...fn, asyncRuntime: { ...fn.asyncRuntime!, plan: semantic.asyncPlan! } } : fn,
    );
    expect(() => deriveNativePromiseResourcePlan({ ...requirements, selectedFunctions, configuration })).toThrow(
      "does not retain its exact semantic plan owner",
    );
  });
  for (const mutation of [
    "wrong-semantic-plan",
    "missing-selected-plan",
    "foreign-attachment",
    "attachment-without-owner",
  ] as const)
    it(`rejects ${mutation} after genuine selected-attachment positive`, () => {
      const { requirements, plan } = actual();
      expect(deriveNativePromiseResourcePlan({ ...requirements, configuration })).toEqual(plan);
      const index = requirements.functions.findIndex((fn) => fn.asyncPlan !== undefined);
      const other = requirements.selectedFunctions.find((fn, i) => i !== index && fn.asyncRuntime !== undefined)!;
      expect(index).toBeGreaterThanOrEqual(0);
      expect(other.asyncRuntime).toBeDefined();
      const functions = requirements.functions.map((fn, i) => {
        if (i !== index) return fn;
        const semanticPlan = fn.asyncPlan!;
        if (mutation === "wrong-semantic-plan")
          return { ...fn, asyncPlan: { ...semanticPlan, entry: 999 as typeof semanticPlan.entry } };
        if (mutation === "attachment-without-owner") return { ...fn, asyncPlan: undefined };
        return fn;
      });
      const selectedFunctions = requirements.selectedFunctions.map((fn, i) => {
        if (i !== index) return fn;
        if (mutation === "missing-selected-plan") return { ...fn, asyncPlan: undefined };
        if (mutation === "foreign-attachment") return { ...fn, asyncRuntime: other.asyncRuntime };
        return fn;
      });
      const error =
        mutation === "foreign-attachment"
          ? "does not retain its exact semantic plan owner"
          : mutation === "attachment-without-owner"
            ? "selected async attachment has no semantic owner"
            : "selected semantic async plan differs";
      expect(() =>
        deriveNativePromiseResourcePlan({ ...requirements, functions, selectedFunctions, configuration }),
      ).toThrow(error);
    });
  for (const mutation of ["missing", "duplicate", "foreign"] as const)
    it(`rejects ${mutation} native resolve provider after positive control`, () => {
      const { requirements, plan } = actual();
      expect(deriveNativePromiseResourcePlan({ ...requirements, configuration })).toEqual(plan);
      const row = requirements.providers.find((provider) => provider.feature === "promise.resolve")!;
      const others = requirements.providers.filter((provider) => provider !== row);
      const providers =
        mutation === "missing"
          ? others
          : mutation === "duplicate"
            ? [...requirements.providers, row]
            : [...others, { ...row, id: "foreign.resolve" as typeof row.id }];
      expect(() => deriveNativePromiseResourcePlan({ ...requirements, providers, configuration })).toThrow(
        "noncanonical promise.resolve provider",
      );
    });
});
