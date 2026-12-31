// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Keep one lowering for a CLI project. A closed graph of numeric module bodies can change
// its arithmetic inputs without changing a binding, call signature, object, startup dependency or refusal.
// Keep only the producer's own straight-line bodies. Rebuild the inventory and run every pass that sees
// the values (including folding, inlining and legalization for the selected backend) on the new arithmetic.

import { ts } from "../../ts-api.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { IrFunction } from "../core/nodes.js";
import { bindArithmetic, bindOutputTexts, entryOutputs, updateNumericSites, type Site } from "./numeric-entry.js";
import { semanticGlobals } from "./semantic-globals.js";
import { numberProof, numberDeclarations } from "./numeric-declarations.js";
import { watchedProgram } from "./watched-program.js";
import { getIrInventoryScannerMetadata } from "../identity.js";
import { loweringTrace } from "../lowering/lowering-trace.js";
import { buildIrPlanningIdentityContext } from "../planning-identity.js";
import { buildIrModuleInitPlan } from "../modules/module-init-plan.js";
import { preparedIrDataMismatch } from "../program/data.js";
import type { IrProgramSourceInput, IrProgramSourcePreparation, scanSourceInventory } from "./program-source.js";

type Graph = NonNullable<typeof watchedProgram>;
export const numericSnapshots = new WeakMap<Graph, ReturnType<typeof capture>>();

function eligible(input: IrProgramSourceInput) {
  return (
    !preparedValidationEnabled() &&
    !loweringTrace.recording &&
    input.isCommand &&
    input.policy.target === "standalone" &&
    input.entrySourceGoal !== "script" &&
    !input.libraryRole &&
    !input.joinSources &&
    !input.oracle &&
    !input.sourceMap &&
    !input.inventoryOptions &&
    !input.importableModules?.length &&
    !input.literalDynamicCodeSources?.length &&
    !input.tellLinearOnlyStep &&
    input.sourceFiles.every((source) => input.codeStrictness?.(source)) &&
    input.sourceFiles.length > 1 &&
    !input.unlowerableBodies?.rows().length &&
    !input.unlowerableBodies?.sites().length
  );
}

function capture(input: IrProgramSourceInput, result: IrProgramSourcePreparation, idle: ReadonlySet<ts.SourceFile>) {
  const { inventory, ir, allocations, ...rest } = result;
  const scanner = getIrInventoryScannerMetadata(inventory);
  const printed = entryOutputs(input.entrySource);
  if (
    !scanner ||
    result.sourceMap ||
    result.numberArrays ||
    result.derivedUnits.length ||
    inventory.classes.length ||
    inventory.allUnits.length !== ir.functions.length ||
    !printed
  )
    return;
  const files = input.sourceFiles.map((source) => ({
    name: source.fileName,
    text: source.text,
    sites: [] as Site[],
    idle: idle.has(source),
  }));
  const rows = new Map(input.sourceFiles.map((source, i) => [source, files[i]!]));
  const indices = new Map(ir.functions.map((body, index) => [body.unitId, index]));
  const declarations = new Map(scanner.units.map((row) => [row.record.id, row.declaration]));
  const sources = new Map(scanner.sources.map((row) => [row.record.id, row.sourceFile]));
  for (const source of input.sourceFiles) {
    if (!ts.isExternalModule(source) || !(source.flags & ts.NodeFlags.JavaScriptFile)) return;
    if (
      source !== input.entrySource &&
      !source.statements.every(
        (statement) =>
          ts.isEmptyStatement(statement) ||
          ts.isImportDeclaration(statement) ||
          ts.isFunctionDeclaration(statement) ||
          ts.isVariableStatement(statement),
      )
    )
      return;
  }
  for (const record of inventory.allUnits) {
    const sourceFile = sources.get(record.sourceId);
    if (!sourceFile) return;
    const index = indices.get(record.id);
    if (index === undefined) return;
    const body = ir.functions[index]!;
    if (sourceFile === input.entrySource && record.kind === "module-init") {
      const row = rows.get(sourceFile)!;
      if (!bindOutputTexts(printed, body, index, sourceFile, row.sites)) return;
      continue;
    }
    if (!watchedProgram?.numeric.has(body) || body.blocks[0]!.instrs.some((op) => op.site !== undefined)) return;
    const sites = rows.get(sourceFile)!.sites;
    const root = record.kind === "module-init" ? sourceFile : declarations.get(record.id);
    if (!root) return;
    if (!bindArithmetic(body, index, root, sourceFile, sites)) return;
  }
  if (!files.some((file) => file.sites.length)) return;
  for (const file of files) file.sites.sort((a, b) => a.start - b.start);
  const proof = numberProof(input.sourceFiles, input.entrySource);
  return {
    files,
    numbers: !!proof,
    presentation: proof?.presented === true,
    entry: input.entrySource.fileName,
    policy: input.policy,
    rest: { ...rest, globals: semanticGlobals(rest.globals) },
    units: inventory.allUnits.map((unit) => unit.id),
    functions: ir.functions.slice(),
    allocations: allocations.snapshot(),
  };
}

type Saved = NonNullable<ReturnType<typeof capture>>;

/** The closed arithmetic bodies can change operations and values, never the kinds
 * of their operands. Check the actual texts in evaluation order before reusing the call proof. */
export function previousNumberDeclarations(sources: readonly ts.SourceFile[], entry: ts.SourceFile) {
  const saved = watchedProgram && numericSnapshots.get(watchedProgram);
  if (
    !saved?.numbers ||
    preparedValidationEnabled() ||
    loweringTrace.recording ||
    entry.fileName !== saved.entry ||
    sources.length !== saved.files.length
  )
    return;
  for (const [i, source] of sources.entries()) {
    const file = saved.files[i]!;
    if (source.fileName !== file.name || !ts.isExternalModule(source) || !(source.flags & ts.NodeFlags.JavaScriptFile))
      return;
    if (source.text !== file.text && !updateNumericSites(file, source)) return;
  }
  return numberDeclarations(sources, saved.presentation ? entry : undefined);
}

// Match the exact checked sources to the producer's last successful snapshot as well. A failed
// compilation can leave those at different revisions. The graph key covers options and resolved edges.
export function sameNumericCommand(
  entry: string,
  checked: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): boolean {
  const saved = watchedProgram && numericSnapshots.get(watchedProgram);
  if (!saved || preparedValidationEnabled() || loweringTrace.recording || entry !== "./" + saved.entry) return false;
  if (Object.keys(current).length !== saved.files.length || Object.keys(checked).length !== saved.files.length)
    return false;
  for (const file of saved.files) {
    const name = "./" + file.name;
    const text = current[name];
    if (checked[name] !== file.text || text === undefined || (text !== file.text && !updateNumericSites(file, text)))
      return false;
  }
  return true;
}

function replay(
  graph: Graph,
  input: IrProgramSourceInput,
  saved: Saved,
  scan: typeof scanSourceInventory,
): IrProgramSourcePreparation | undefined {
  const sources = input.sourceFiles;
  if (
    sources.length !== saved.files.length ||
    input.entrySource.fileName !== saved.entry ||
    preparedIrDataMismatch(saved.policy, input.policy) !== undefined
  )
    return;
  const idle = new Set<ts.SourceFile>();
  const moved = new Set<ts.SourceFile>();
  const functions = saved.functions.slice();
  const files = saved.files.slice();
  for (const [index, source] of sources.entries()) {
    const file = saved.files[index]!;
    if (source.fileName !== file.name) return;
    if (file.idle) idle.add(source);
    if (source.text === file.text) continue;
    const edited = updateNumericSites(file, source, functions);
    if (!edited) return;
    files[index] = edited;
    // Equal file lengths alone are not sufficient. Two tokens can grow and shrink in the same edit.
    if (edited.sites.some((site, i) => site.end !== file.sites[i]!.end)) moved.add(source);
  }
  // Only operands and operations at proven sites changed. Imports, declarations and
  // exports were selected on this graph already. Keep the current scanner's records.
  const { inventory } = scan(input, idle);
  if (
    inventory.classes.length ||
    inventory.terminalUnits.some((unit) => unit.directFailure) ||
    inventory.allUnits.length !== saved.units.length ||
    inventory.allUnits.some((unit, i) => unit.id !== saved.units[i])
  )
    return;
  // Declaration and evaluation ranges, including legacy queue keys, move when the token length changes.
  const identity = moved.size ? buildIrPlanningIdentityContext(inventory) : undefined;
  const startup = !identity
    ? saved.rest.startup
    : saved.rest.startup.map((plan) => {
        const sourceFile = identity.sourceFileBySourceId.get(plan.sourceId)!;
        if (!moved.has(sourceFile)) return plan;
        const { bindings, evaluations, exports } = buildIrModuleInitPlan({
          sourceFile,
          checker: input.checker,
          identityContext: identity,
          target: "standalone",
          deferTopLevelInit: input.deferTopLevelInit,
          carrierExports: input,
          scriptVarModel: "with-for-in-of-heads",
        });
        return { ...plan, bindings, evaluations, exports };
      });
  // Publish only after every changed file matched. Never mutate the preceding revision on a miss.
  numericSnapshots.set(graph, { ...saved, files, functions: functions.slice(), rest: { ...saved.rest, startup } });
  return {
    ...saved.rest,
    inventory,
    ir: { functions },
    startup,
    allocations: AllocSiteRegistry.overSnapshot(saved.allocations),
  };
}

export function previousNumericProgram(input: IrProgramSourceInput, scan: typeof scanSourceInventory) {
  if (!watchedProgram) return;
  const saved = numericSnapshots.get(watchedProgram);
  if (saved && eligible(input)) return replay(watchedProgram, input, saved, scan);
}

export function keepNumericProgram(
  input: IrProgramSourceInput,
  result: IrProgramSourcePreparation,
  idle: ReadonlySet<ts.SourceFile>,
) {
  if (watchedProgram) numericSnapshots.set(watchedProgram, eligible(input) ? capture(input, result, idle) : undefined);
}
