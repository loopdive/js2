// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import * as ownership from "../src/ir/analysis/ownership.js";
import * as escapeAnalysis from "../src/ir/analysis/escape.js";
import * as encoding from "../src/ir/analysis/encoding.js";
import * as dominance from "../src/ir/analysis/dominance.js";
import * as fold from "../src/ir/passes/constant-fold.js";
import * as dead from "../src/ir/passes/dead-code.js";
import * as cfg from "../src/ir/passes/simplify-cfg.js";
import * as core from "../src/ir/passes/gvn-core.js";
import * as mono from "../src/ir/passes/monomorphize.js";
import * as inlinedBodies from "../src/ir/prepared-program/inlined-bodies.js";
import * as inline from "../src/ir/passes/inline-small.js";
import * as tagged from "../src/ir/passes/tagged-unions.js";
import * as batch from "../src/ir/passes/batch-string-concat.js";
import * as allocations from "../src/ir/verify-alloc.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { asBlockId, asValueId, type IrFunction } from "../src/ir/nodes.js";
import { createDerivedIrUnitId } from "../src/shared/contracts/identity-values.js";
import { resolveIrPreparationControlsFromEnv } from "../src/ir/prepared-program/program-middleend.js";
import {
  optimizePreparedIrProgramIr,
  type IrPreparationControls,
} from "../src/ir/prepared-program/program-middleend-ir.js";
import {
  cleanedUp,
  duplicateFunction,
  evaluateNumeric,
  f64,
  identityFunction,
  producerInput,
  sourceId,
  unitId,
} from "./helpers/typed-middleend-fixtures.js";

// A recursive call keeps the unit reference through inlining. A leaf has no calls to specialize.
function withCall(fn: IrFunction): IrFunction {
  const block = fn.blocks[0]!;
  const result = asValueId(fn.valueCount);
  return {
    ...fn,
    valueCount: fn.valueCount + 1,
    blocks: [
      {
        ...block,
        instrs: [
          ...block.instrs,
          {
            kind: "call",
            target: irUnitFuncRef(fn),
            args: [asValueId(fn.valueCount - 1)],
            result,
            resultType: fn.resultTypes[0]!,
          },
        ],
      },
    ],
  };
}

const disabled: IrPreparationControls = Object.freeze({
  gvnMode: "off",
  ownership: false,
  escape: false,
  verifyIntermediateAllocations: false,
  verifyDominanceNaive: false,
});
const envNames = [
  "JS2WASM_IR_GVN",
  "JS2WASM_IR_OWNERSHIP",
  "JS2WASM_IR_ESCAPE",
  "IR_VERIFY_ALLOC",
  "JS2WASM_IR_VERIFY_DOMINANCE_NAIVE",
];
function ambient(value: string) {
  for (const name of envNames) vi.stubEnv(name, value);
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("resolved middle-end controls and historical compatibility", () => {
  it.each([undefined, "", "0", "off", "false", "TRUE", "1", "true", "poison"])(
    "resolves exactly five switches, value numbering on by default (#9051), for %s",
    (value) => {
      for (const name of envNames) vi.stubEnv(name, value);
      const controls = resolveIrPreparationControlsFromEnv();
      const bool = value === "1" || value === "true";
      expect(controls).toEqual({
        gvnMode: value === "poison" ? "poison" : ["0", "off", "false"].includes(value ?? "") ? "off" : "on",
        ownership: bool,
        escape: bool,
        verifyIntermediateAllocations: bool,
        verifyDominanceNaive: value === "1",
      });
      expect(Object.isFrozen(controls)).toBe(true);
      expect(Reflect.ownKeys(controls)).toHaveLength(5);
    },
  );

  it.each([false, true])(
    "preserves fold/GVN/dead/CFG order and identity termination (force ten rounds=%s)",
    (changing) => {
      const events: string[] = [];
      const step = (name: string, changed: boolean) => () => {
        events.push(name);
        return changed;
      };
      vi.spyOn(fold, "foldConstants").mockImplementation(step("fold", changing));
      vi.spyOn(core, "reuseValues").mockImplementation(step("gvn", false));
      vi.spyOn(dead, "dropDeadCode").mockImplementation(step("dead", false));
      vi.spyOn(cfg, "joinBlocks").mockImplementation(step("cfg", false));
      const fn = identityFunction();
      // The steps only say that they changed something, so the function comes back as it is.
      expect(cleanedUp(fn, "on", core.createGvnCounters())).toBe(fn);
      expect(events).toEqual(Array.from({ length: changing ? 10 : 1 }, () => ["fold", "gvn", "dead", "cfg"]).flat());
    },
  );

  it.each(["off", "on", "poison"] as const)(
    "uses explicit %s under contradictory ambient mode with nonempty real IR",
    (mode) => {
      ambient(mode === "off" ? "1" : "off");
      const input = producerInput([duplicateFunction()]);
      const counters = core.createGvnCounters();
      const naive = vi.spyOn(dominance, "crossCheckDominance");
      const result = optimizePreparedIrProgramIr(
        input,
        new AllocSiteRegistry(),
        { ...disabled, gvnMode: mode },
        counters,
      );
      expect(result.ir.functions).toHaveLength(1);
      expect(evaluateNumeric(result.ir.functions[0]!)).toBe(mode === "poison" ? 424247 : 10);
      expect(counters).toEqual({
        // The round after it only looks for constants (#9544), later calls skip a function no pass changes (#8730).
        functions: mode === "off" ? 0 : 1,
        merged: mode === "on" ? 1 : 0,
        poisoned: mode === "poison" ? 1 : 0,
      });
      expect(naive).not.toHaveBeenCalled();
      expect(result.derivedUnits).toEqual([]);
    },
  );

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])("honors ownership=%s escape=%s independently of ambient settings", (wantOwnership, wantEscape) => {
    ambient(wantOwnership || wantEscape ? "off" : "true");
    const own = vi.spyOn(ownership, "analyzeOwnership");
    const esc = vi.spyOn(escapeAnalysis, "analyzeEscape");
    const enc = vi.spyOn(encoding, "analyzeEncoding");
    const fn = identityFunction();
    const result = optimizePreparedIrProgramIr(
      producerInput([fn]),
      new AllocSiteRegistry(),
      { ...disabled, ownership: wantOwnership, escape: wantEscape },
      core.createGvnCounters(),
    );
    expect(result.ir.functions).toEqual([fn]);
    expect(result.ir.functions[0]).toBe(fn);
    expect(own).toHaveBeenCalledTimes(wantOwnership || wantEscape ? 1 : 0);
    expect(esc).toHaveBeenCalledTimes(wantEscape ? 1 : 0);
    expect(enc).toHaveBeenCalledTimes(2);
    if (wantEscape) expect(esc.mock.calls[0]![2]).toBe(own.mock.results[0]!.value);
  });

  it.each([
    [false, false, 0],
    // The first round and the end of the pipeline; the verification after inlining is for a function it changed (#8730).
    [true, false, 2],
    [true, true, 3],
  ])("passes explicit naive=%s to every verification, inlining changed=%s", (enabled, inlined, calls) => {
    ambient(enabled ? "off" : "1");
    if (inlined)
      vi.spyOn(inline, "inlineSmall").mockImplementation((mod) => ({
        functions: mod.functions.map((fn) => ({ ...fn })),
      }));
    const naive = vi.spyOn(dominance, "crossCheckDominance");
    optimizePreparedIrProgramIr(
      producerInput([withCall(identityFunction())]),
      new AllocSiteRegistry(),
      { ...disabled, verifyDominanceNaive: enabled },
      core.createGvnCounters(),
    );
    expect(naive).toHaveBeenCalledTimes(calls);
  });

  it("(#8730) goes on cleaning a function whose first round ran out of iterations", () => {
    ambient("off");
    const fn = identityFunction();
    const last = fn.blocks[0]!;
    // Each iteration merges one block, so ten of them leave four of the fourteen jumps.
    const blocks = Array.from({ length: 15 }, (_, id) => ({
      ...last,
      id: asBlockId(id),
      terminator:
        id === 14 ? last.terminator : ({ kind: "br", branch: { target: asBlockId(id + 1), args: [] } } as const),
    }));
    const { ir } = optimizePreparedIrProgramIr(
      producerInput([{ ...fn, blocks }]),
      new AllocSiteRegistry(),
      disabled,
      core.createGvnCounters(),
    );
    expect(ir.functions[0]!.blocks).toHaveLength(1);
  });

  it.each([
    [false, "1", 0],
    [true, "off", 1],
    [undefined, "1", 1],
    [undefined, "true", 0],
  ] as const)("fourth verifier option %s with env %s makes %s naive calls", (explicit, env, calls) => {
    vi.stubEnv("JS2WASM_IR_VERIFY_DOMINANCE_NAIVE", env);
    const naive = vi.spyOn(dominance, "crossCheckDominance");
    expect(
      verifyIrFunction(
        identityFunction(),
        undefined,
        undefined,
        explicit === undefined ? undefined : { verifyDominanceNaive: explicit },
      ),
    ).toEqual([]);
    expect(naive).toHaveBeenCalledTimes(calls);
  });

  it.each([false, true])(
    "performs intermediate allocation checks iff explicit %s, with a real missing allocation control",
    (enabled) => {
      ambient(enabled ? "off" : "1");
      const fn: IrFunction = {
        ...identityFunction(),
        params: [],
        resultTypes: [{ kind: "string" }],
        blocks: [
          {
            ...identityFunction().blocks[0]!,
            instrs: [{ kind: "string.const", value: "nonempty", result: asValueId(0), resultType: { kind: "string" } }],
          },
        ],
      };
      const registry = new AllocSiteRegistry();
      expect(verifyIrFunction(fn, undefined, undefined, { verifyDominanceNaive: false })).toEqual([]);
      expect(allocations.verifyAllocProvenance(fn, registry)).toHaveLength(1);
      const check = vi.spyOn(allocations, "assertFinalAllocProvenance");
      const run = () =>
        optimizePreparedIrProgramIr(
          producerInput([fn]),
          registry,
          { ...disabled, verifyIntermediateAllocations: enabled },
          core.createGvnCounters(),
        );
      if (enabled) {
        expect(run).toThrow(/missing an AllocSiteId/);
        expect(check).toHaveBeenCalledTimes(1);
      } else {
        expect(run().ir.functions).toHaveLength(1);
        expect(check).not.toHaveBeenCalled();
      }
    },
  );

  it.each([true, false])("preserves module pass order and counters when batching applies: %s", (concat) => {
    ambient("off");
    // Run all passes on an unchanged body so only batching adds another GVN pass.
    vi.spyOn(inlinedBodies, "hasUnitReferences").mockReturnValue(true);
    const events: string[] = [];
    const implementations = {
      inline: inline.inlineSmall,
      mono: mono.monomorphize,
      tagged: tagged.runTaggedUnions,
      batch: batch.batchStringConcat,
      gvn: core.reuseValues,
    };
    vi.spyOn(inline, "inlineSmall").mockImplementation((...args) => {
      events.push("inline");
      return implementations.inline(...args);
    });
    vi.spyOn(mono, "monomorphize").mockImplementation((...args) => {
      events.push("mono");
      return implementations.mono(...args);
    });
    vi.spyOn(tagged, "runTaggedUnions").mockImplementation((...args) => {
      events.push("tagged");
      return implementations.tagged(...args);
    });
    vi.spyOn(batch, "batchStringConcat").mockImplementation((...args) => {
      events.push("batch");
      return { ...implementations.batch(...args) };
    });
    const counter = core.createGvnCounters();
    vi.spyOn(core, "reuseValues").mockImplementation((...args) => {
      events.push("gvn");
      expect(args[2]).toBe(counter);
      return implementations.gvn(...args);
    });
    const fn = identityFunction();
    const string = { kind: "string" } as const;
    const input = producerInput([
      concat
        ? {
            ...fn,
            params: [{ name: "x", type: string, value: asValueId(0) }],
            resultTypes: [string],
            valueCount: 2,
            blocks: [
              {
                ...fn.blocks[0]!,
                instrs: [
                  {
                    kind: "string.concat",
                    lhs: asValueId(0),
                    rhs: asValueId(0),
                    result: asValueId(1),
                    resultType: string,
                  },
                ],
                terminator: { kind: "return", values: [asValueId(1)] },
              },
            ],
          }
        : fn,
    ]);
    const result = optimizePreparedIrProgramIr(
      { ...input, policy: { ...input.policy, stringConcatMany: { batch: "native" } } },
      new AllocSiteRegistry(),
      { ...disabled, gvnMode: "on" },
      counter,
    );
    expect(events).toEqual(["gvn", "inline", "mono", "tagged", ...(concat ? ["batch", "gvn"] : [])]);
    expect(counter).toEqual({ functions: concat ? 2 : 1, merged: 0, poisoned: 0 });
    expect(result.ir.functions[0]).toEqual(input.ir.functions[0]);
  });

  // Deliberate producer-output controls: natural clone discovery is separately
  // covered by issue-3520-monomorphize-identity.test.ts, not asserted by this seam.
  it.each(["valid", "contradictory", "missing-owner"])(
    "preserves derived insertion order and exact owners: %s",
    (scenario) => {
      const input = producerInput([withCall(identityFunction(0)), identityFunction(1)]);
      vi.spyOn(mono, "monomorphize").mockImplementation((module) => {
        const parents = [...module.functions].reverse();
        const records = parents.map((parent, ordinal) => {
          const provenance = {
            parentId: scenario === "missing-owner" ? unitId(99) : parent.unitId,
            role: "monomorphization-clone" as const,
            ordinal,
          };
          return { ...provenance, id: createDerivedIrUnitId(provenance) };
        });
        return {
          module: {
            ...module,
            functions: [
              ...module.functions,
              ...records.map((record, index) => ({
                ...parents[index]!,
                unitId: record.id,
                name: `clone${index}`,
                exported: false,
              })),
            ],
          },
          cloneSignatures: new Map(
            records.map((record, index) => [record.id, { name: `clone${index}`, params: [f64], returnType: f64 }]),
          ),
          cloneOrigins: new Map(
            records.map((record) => [record.id, scenario === "contradictory" ? unitId(99) : record.parentId]),
          ),
          cloneUnitProvenance: new Map(records.map((record) => [record.id, record])),
        };
      });
      const run = () => optimizePreparedIrProgramIr(input, new AllocSiteRegistry(), disabled, core.createGvnCounters());
      if (scenario !== "valid") {
        expect(run).toThrow(scenario === "contradictory" ? /contradictory provenance/ : /no original owner/);
        return;
      }
      const result = run();
      expect(result.ir.functions).toHaveLength(4);
      expect(
        result.derivedUnits.map((record) => [record.parentId, record.terminalOwnerId, record.sourceId, record.ordinal]),
      ).toEqual([
        [unitId(1), unitId(1), sourceId, 0],
        [unitId(0), unitId(0), sourceId, 1],
      ]);
      expect(result.ir.functions.slice(2).map((fn) => fn.unitId)).toEqual(
        result.derivedUnits.map((record) => record.id),
      );
    },
  );
});
