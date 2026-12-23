// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { analyzeMultiSource } from "../../src/checker/index.js";
import { captureTypedIrProgramInput, prepareIrProgramSources } from "../../src/ir/prepared-program/program-source.js";
import type { TypedIrProgramOptions } from "../../src/ir/program-input.js";
import type { IrProgramPreparationResult, PreparedIrProgram } from "../../src/ir/prepared-program/program.js";
import { preparedCodeStrictness } from "../../src/compiler/prepared-code-strictness.js";
import { buildIrUnitInventory } from "../../src/ir/identity.js";
import { buildIrPlanningIdentityContext } from "../../src/ir/planning-identity.js";
import { prepareSourceClosureInvocations } from "../../src/ir/functions/source-closure-invocation.js";

export const typedOptions: TypedIrProgramOptions = Object.freeze({
  policy: Object.freeze({ target: "standalone", backend: "wasmgc" }),
  runtimePolicies: Object.freeze([Object.freeze({ target: "standalone", backend: "wasmgc" })]),
  controls: Object.freeze({
    gvnMode: "off",
    ownership: false,
    escape: false,
    verifyIntermediateAllocations: false,
    verifyDominanceNaive: false,
  }),
});

export const scalarFiles = {
  "./math.ts": "export function double(x: number): number { return x * 2; }",
  "./entry.ts": 'import { double as twice } from "./math"; export function main(): number { return twice(20) + 2; }',
};

export const startupFiles = {
  "./base.ts": "export let digit: number = 1; digit = digit * 10 + 3;",
  "./entry.ts":
    'import { digit } from "./base"; let answer: number = digit * 10 + 2; export function read(): number { return answer; }',
};

/** `startupFiles` with `var` bindings: live storage and two initializer owners, with no TDZ read. */
export const liveStartupFiles = {
  "./base.ts": "export var digit: number = 1; digit = digit * 10 + 3;",
  "./entry.ts":
    'import { digit } from "./base"; var answer: number = digit * 10 + 2; export function read(): number { return answer; }',
};

export function sourceInput(files: Record<string, string> = scalarFiles, reverse = false) {
  const ast = analyzeMultiSource(files, "./entry.ts");
  return {
    sourceFiles: reverse ? [...ast.sourceFiles].reverse() : ast.sourceFiles,
    entrySource: ast.entryFile,
    checker: ast.checker,
    policy: typedOptions.policy,
    deferTopLevelInit: false,
    // (#7489) The compiler's strictness, as `compiler.ts` passes it: a function object's own `caller` reads it.
    codeStrictness: preparedCodeStrictness(undefined),
  };
}

export function sourcePacket(files: Record<string, string> = scalarFiles, reverse = false) {
  const source = prepareIrProgramSources(sourceInput(files, reverse));
  if (source.kind !== "prepared") throw new Error(`${source.kind}: ${source.detail}`);
  return { source, packet: captureTypedIrProgramInput(source) };
}

export function requireProgram(result: IrProgramPreparationResult): PreparedIrProgram {
  if (result.kind !== "prepared") throw new Error(`${result.kind}: ${result.detail}`);
  return result.program;
}

/** The closure-invocation planner on its own, with the identity and diagnostic cursor the driver supplies. */
export function closureInvocationPlans(
  input: Pick<ReturnType<typeof sourceInput>, "checker" | "sourceFiles" | "entrySource">,
) {
  const inventory = buildIrUnitInventory(input.sourceFiles, { checker: input.checker, entrySource: input.entrySource });
  const identity = buildIrPlanningIdentityContext(inventory);
  return prepareSourceClosureInvocations(input.checker, input.sourceFiles, identity, { active: undefined });
}
