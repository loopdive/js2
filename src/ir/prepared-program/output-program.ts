// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Keep the producer's lowering for single-file commands when only
// a proven comparison bound or a final output changes. Rebuild the inventory
// and let the middle end inspect the current IR in either case.

import type { LocalBodies } from "./local-bodies.js";
import { ts } from "../../ts-api.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { IR_CLASS_SHAPE_CELL } from "../core/types.js";
import { loweringTrace } from "../lowering/lowering-trace.js";
import {
  type ComparisonSite,
  comparisonSites,
  initialComparison,
  trackComparisons,
  changeBounds,
} from "./comparison-bounds.js";
import { trackLiteral } from "../lowering/output-literal.js";
import { bindOutputTexts, updateText, type Site } from "./numeric-entry.js";
import { keepNumericProgram, previousNumericProgram } from "./numeric-program.js";
import { invocation, readOptimization } from "./optimization-store.js";
import { isolated } from "./output-text.js";
import type { IrProgramSourceInput, IrProgramSourcePreparation, scanSourceInventory } from "./program-source.js";
import { sameInput } from "./same-input.js";
import { semanticGlobals } from "./semantic-globals.js";

type Scan = typeof scanSourceInventory;
type Candidate = {
  comparisons: ReturnType<typeof trackComparisons>;
  token: ts.StringLiteral | undefined;
  origins: ReturnType<typeof trackLiteral>;
};
const candidates = new WeakMap<IrProgramSourceInput, Candidate>();

function eligible(input: IrProgramSourceInput) {
  const { entrySource, sourceFiles, policy } = input;
  if (
    sourceFiles.length !== 1 ||
    sourceFiles[0] !== entrySource ||
    !(entrySource.flags & ts.NodeFlags.JavaScriptFile) ||
    !input.isCommand ||
    policy.target !== "standalone" ||
    policy.backend !== "linear" ||
    preparedValidationEnabled() ||
    loweringTrace.recording ||
    input.entrySourceGoal === "script" ||
    input.libraryRole ||
    input.joinSources ||
    input.oracle ||
    input.sourceMap ||
    input.inventoryOptions ||
    input.importableModules?.length ||
    input.literalDynamicCodeSources?.length ||
    input.tellLinearOnlyStep ||
    input.unlowerableBodies?.rows().length
  )
    return false;
  return true;
}

function lastOutput({ entrySource }: IrProgramSourceInput) {
  const last = entrySource.statements.at(-1);
  if (!last || !ts.isExpressionStatement(last)) return;
  const call = last.expression;
  if (!ts.isCallExpression(call) || call.questionDotToken || call.arguments.length !== 1) return;
  const {
    expression: target,
    arguments: [token],
  } = call;
  if (
    ts.isPropertyAccessExpression(target) &&
    !target.questionDotToken &&
    target.name.text === "log" &&
    ts.isIdentifier(target.expression) &&
    target.expression.text === "console" &&
    token &&
    ts.isStringLiteral(token)
  )
    return token;
}

// The command key already includes compile options, paths and resolutions.
// Also compare the actual projection choices at this lowering boundary.
function choices(input: IrProgramSourceInput) {
  const { sourceFiles, entrySource, checker, codeStrictness, unlowerableBodies, ...rest } = input;
  return {
    ...rest,
    name: entrySource.fileName,
    strict: codeStrictness?.(entrySource),
    throws: unlowerableBodies?.throwsErrors,
  };
}

function outputSite({ token, origins }: Candidate, { ir }: IrProgramSourcePreparation, source: ts.SourceFile) {
  if (!token) return;
  const origin = origins[0];
  if (!origin || origins.length !== 1) return;
  const index = ir.functions.findIndex((fn) => fn.unitId === origin.unit);
  const fn = ir.functions[index];
  const sites: Site[] = [];
  if (!fn || !bindOutputTexts([token], fn, index, source, sites)) return;
  const site = sites[0]!;
  const literal = fn.blocks[0]!.instrs[site.instruction];
  if (literal?.result !== origin.result || literal.kind !== "string.const") return;
  return site;
}

function capture(input: IrProgramSourceInput, result: IrProgramSourcePreparation, candidate: Candidate) {
  if (result.sourceMap || result.allocations.size > 32768) return;
  const { inventory, ir, allocations, ...rest } = result;
  const aborts = input.unlowerableBodies?.snapshotSites();
  if (input.unlowerableBodies && !aborts) return;
  const site = outputSite(candidate, result, input.entrySource);
  const bounds: ComparisonSite[] = comparisonSites(candidate.comparisons, ir.functions);
  if (!site && !bounds.length) return;
  return {
    site,
    bounds,
    aborts,
    text: input.entrySource.text,
    choices: choices(input),
    units: inventory.allUnits.map((unit) => unit.id),
    rest: { ...rest, globals: semanticGlobals(rest.globals) },
    functions: ir.functions.slice(),
    allocations: allocations.snapshot(),
  };
}

export type SavedOutputProgram = NonNullable<ReturnType<typeof capture>> & { locals?: LocalBodies };

function updateOutput(
  site: Site,
  token: ts.StringLiteral,
  source: ts.SourceFile,
  saved: SavedOutputProgram,
  functions: SavedOutputProgram["functions"],
) {
  const { text } = saved;
  const { start, end, index, instruction } = site;
  const literal = functions[index]?.blocks[0]?.instrs[instruction];
  return (
    token.getStart(source) + 1 === start &&
    token.end - 1 === end &&
    token.text === source.text.slice(start, end) &&
    token.text !== text.slice(start, end) &&
    source.text.startsWith(text.slice(0, start)) &&
    source.text.endsWith(text.slice(end)) &&
    literal?.kind === "string.const" &&
    updateText(site, text, source.text, functions) &&
    isolated(saved.functions, new Set([literal]), new Set([literal.value, token.text]))
  );
}

function previousSingleFile(
  input: IrProgramSourceInput,
  token: ts.StringLiteral | undefined,
  saved: SavedOutputProgram,
  comparisons: Candidate["comparisons"],
  scan: Scan,
) {
  const source = input.entrySource;
  const { text, site } = saved;
  if (source.text.length !== text.length || !sameInput(saved.choices, choices(input))) return;
  const functions = saved.functions.slice();
  const bound = changeBounds(functions, saved.bounds, text, source.text, comparisons);
  if (!bound && !(site && token && updateOutput(site, token, source, saved, functions))) return;
  const { inventory } = scan(input, new Set());
  if (
    inventory.terminalUnits.some((unit) => unit.directFailure) ||
    inventory.allUnits.length !== saved.units.length ||
    inventory.allUnits.some((unit, i) => unit.id !== saved.units[i])
  )
    return;
  if (saved.aborts && !input.unlowerableBodies?.restoreSites(saved.aborts)) return;
  if (bound && invocation) invocation.bound = bound;
  return {
    ...saved.rest,
    inventory,
    ir: { functions },
    allocations: AllocSiteRegistry.overSnapshot(saved.allocations),
  };
}

export function previousSourceProgram(input: IrProgramSourceInput, scan: Scan) {
  const numeric = previousNumericProgram(input, scan);
  if (numeric) {
    invocation?.preparePasses?.();
    return numeric;
  }
  if (!invocation || input.unlowerableBodies?.sites().length) return;
  invocation.source = undefined;
  invocation.bound = undefined;
  if (!eligible(input)) return;
  const token = lastOutput(input);
  const comparisons = trackComparisons(input.entrySource);
  if (!token && !comparisons.length) return;
  const saved = readOptimization(invocation, IR_CLASS_SHAPE_CELL)?.source;
  const known = saved && previousSingleFile(input, token, saved, comparisons, scan);
  if (known) {
    invocation.source = {
      ...saved,
      locals: undefined,
      text: input.entrySource.text,
      functions: known.ir.functions.slice(),
    };
    if (saved.bounds.length) invocation.preparePasses?.();
    return known;
  }
  candidates.set(input, { token, origins: token ? trackLiteral(token) : [], comparisons });
}

export function keepSourceProgram(
  input: IrProgramSourceInput,
  result: IrProgramSourcePreparation,
  idle: ReadonlySet<ts.SourceFile>,
) {
  keepNumericProgram(input, result, idle);
  const candidate = candidates.get(input);
  const disk = invocation;
  if (!disk || !candidate || idle.size || !eligible(input) || lastOutput(input) !== candidate.token) return;
  const source = capture(input, result, candidate);
  disk.source = source;
  if (!source?.bounds.length) return;
  // A full optimization, if retained, replaces this pending source-only write.
  disk.pending = () => disk.store.write(IR_CLASS_SHAPE_CELL, { source });
  // With several candidates wait for an edit to identify the changing operand.
  if (source.bounds.length !== 1) return;
  const bound = initialComparison(source.functions, source.bounds[0]!, candidate.comparisons);
  if (!bound) return;
  disk.bound = bound;
  return { ...result, ir: { ...result.ir, functions: source.functions.slice() } };
}
