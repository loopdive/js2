// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { sourcePacket } from "./helpers/typed-program-fixtures.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import {
  subscribePreparedIrProgram,
  type PreparedIrProgramObservation,
} from "../src/ir/prepared-program/program-observation.js";
import { assertPreparedIrProgram } from "../src/ir/program-validation.js";
import {
  freezePreparedIrValue,
  preparedIrReadonlyMap,
  type PreparedIrProgram,
} from "../src/ir/prepared-program/program.js";
import type { RuntimeManifestPolicy } from "../src/ir/runtime-manifest.js";
import type { IrInstr } from "../src/ir/nodes.js";
import { rebuiltPreparedData } from "./helpers/rebuilt-prepared-data.js";

const HOST: RuntimeManifestPolicy = { backend: "wasmgc", target: "host" };
const LINEAR: RuntimeManifestPolicy = { backend: "linear", target: "host" };

function prepare(source: string, policies: readonly RuntimeManifestPolicy[]) {
  const ast = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
  return prepareWholeIrProgram({
    sourceFiles: ast.sourceFiles,
    entrySource: ast.entryFile,
    checker: ast.checker,
    policy: HOST,
    runtimePolicies: policies,
    deferTopLevelInit: false,
  });
}

function intrinsic(program: PreparedIrProgram, projection?: number): Extract<IrInstr, { kind: "intrinsic" }> {
  const fn = projection === undefined ? program.ir.functions[0]! : program.runtime[projection]!.prepared.functions[0]!;
  const instruction = fn.blocks[0]!.instrs.find((item) => item.kind === "intrinsic");
  if (!instruction || instruction.kind !== "intrinsic") throw new Error("positive intrinsic population disappeared");
  return instruction;
}

describe("one semantic program with complete runtime projections", () => {
  it("attaches the square root backend instruction before whole-program simplification", () => {
    const { packet } = sourcePacket({
      "./entry.ts": "export function root(value: number): number { return Math.sqrt(value); }",
    });
    for (const policy of [HOST, LINEAR]) {
      const prepared = prepareIrRuntimeManifest({
        functions: packet.ir.functions,
        sourceFile: "./entry.ts",
        policy,
        includeEmpty: true,
      });
      expect(prepared.functions[0]!.blocks[0]!.instrs).toContainEqual(
        expect.objectContaining({
          kind: "intrinsic",
          id: "math.sqrt",
          provider: { kind: "backend-op", opcode: "f64.sqrt" },
        }),
      );
    }
  });

  it("prepares once for both backends and independently validates actual provider attachments", () => {
    const observations: PreparedIrProgramObservation[] = [];
    const unsubscribe = subscribePreparedIrProgram((event) => observations.push(event));
    let result: ReturnType<typeof prepare>;
    try {
      // The optimizer rewrites sqrt to a unary operation. Keep a callable
      // intrinsic in the same body to exercise provider attachment and replay.
      result = prepare("export function root(value: number): number { return Math.cos(Math.sqrt(value)); }", [
        HOST,
        LINEAR,
      ]);
    } finally {
      unsubscribe();
    }
    if (result.kind !== "prepared") throw new Error(result.detail);
    const { program } = result;
    expect(program.inventory.terminalUnits).toHaveLength(1);
    expect(program.runtime.map((item) => `${item.backend}:${item.target}`)).toEqual(["wasmgc:host", "linear:host"]);
    expect(observations.map((event) => event.phase)).toEqual(["prepared"]);
    expect(observations[0]!.program).toBe(program);
    for (const view of [program.ir, ...program.runtime.map((projection) => projection.prepared)]) {
      expect(view.functions[0]!.blocks[0]!.instrs).toContainEqual(
        expect.objectContaining({ kind: "unary", op: "f64.sqrt" }),
      );
    }
    expect(intrinsic(program).id).toBe("math.cos");
    expect(intrinsic(program).provider).toBeUndefined();
    for (const index of [0, 1]) {
      expect(intrinsic(program, index).provider).toEqual({
        kind: "callable",
        target: irIntrinsicFuncRef("math.cos", "Math_cos"),
      });
      expect(program.runtime[index]!.prepared.functions[0]!.blocks).not.toBe(program.ir.functions[0]!.blocks);
    }
    expect(() => assertPreparedIrProgram(program)).not.toThrow();
    const replayed = {
      ...program,
      runtime: freezePreparedIrValue(rebuiltPreparedData(program.runtime)) as PreparedIrProgram["runtime"],
    };
    expect(replayed.runtime[0]!.prepared.functions[0]!.blocks).not.toBe(
      program.runtime[0]!.prepared.functions[0]!.blocks,
    );
    expect(() => assertPreparedIrProgram(replayed)).not.toThrow();
    const projection = program.runtime[1]!;
    const fn = projection.prepared.functions[0]!;
    const changed = {
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instrs: block.instrs.map((item) =>
          item.kind === "intrinsic"
            ? { ...item, provider: { kind: "backend-op" as const, opcode: "f64.abs" as const } }
            : item,
        ),
      })),
    };
    const invalid = {
      ...program,
      runtime: [program.runtime[0]!, { ...projection, prepared: { ...projection.prepared, functions: [changed] } }],
    };
    expect(() => assertPreparedIrProgram(invalid)).toThrow("provider");
    expect(() => assertPreparedIrProgram({ ...program, ir: { functions: projection.prepared.functions } })).toThrow(
      "physical intrinsic provider",
    );
    const wrongProviders = {
      ...projection,
      prepared: {
        ...projection.prepared,
        providers: preparedIrReadonlyMap([...projection.prepared.providers].slice(0, 0)),
      },
    };
    expect(() => assertPreparedIrProgram({ ...program, runtime: [program.runtime[0]!, wrongProviders] })).toThrow(
      "providers",
    );
  });

  it("rejects ambiguous backend/target pairs even when their nested policies differ", () => {
    expect(() =>
      prepare("export function root(value: number): number { return Math.sqrt(value); }", [
        HOST,
        { ...HOST, numberBoundary: { box: "host", unbox: "host" } },
      ]),
    ).toThrow("duplicate a backend/target pair");
  });
});
