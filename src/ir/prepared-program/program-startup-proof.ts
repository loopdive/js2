// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { classInitializerPlacement } from "../../shared/class-syntax.js";
import { isClassMemberDeclaration } from "../classes/class-values.js";
import { moduleEnforcesStartup, runsAtStartup } from "../program/startup.js";
import { holdsBuiltins } from "../realm-library/program-parts.js";
import type { IrBindingId, IrUnitId } from "../identity.js";
import type { IrModuleInitPlan } from "../modules/module-init-plan.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import { literalBindingType } from "../modules/module-binding-script-var.js";
import type { DynamicImports } from "../modules/dynamic-imports.js";
import type { LiteralDynamicCodeReceipt } from "../eval/literal-dynamic-code.js";

/** A read is safe if its caller runs after startup or its binding precedes every possible caller. */
export function startupProof(
  checker: ts.TypeChecker,
  identity: IrPlanningIdentityContext,
  statements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>,
  startup: readonly IrModuleInitPlan[],
  imports: DynamicImports,
  code: LiteralDynamicCodeReceipt,
): (unit: IrUnitId, binding: IrBindingId) => boolean {
  const late = postStartupCallableUnits(checker, identity, statements, startup);
  if (imports.asyncGraph || imports.sitesOf.size || code.sources.size) return (unit) => late.has(unit);
  const early = initializedAtStart(identity, startup, statements);
  return (unit, binding) => early.has(binding) || late.has(unit);
}

/**
 * Reuse the existing post-wasm-start TDZ fact for a complete program. Any
 * source function referenced by startup (including callbacks/function values)
 * is conservatively reachable before startup finishes, as are its callees, and so is every class member.
 * No declared type or source-name convention proves initialization here.
 */
function postStartupCallableUnits(
  checker: ts.TypeChecker,
  identity: IrPlanningIdentityContext,
  moduleInitStatements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>,
  startup: readonly IrModuleInitPlan[],
): ReadonlySet<IrUnitId> {
  if (startup.some((plan) => plan.executable && plan.invocation.kind !== "wasm-start")) return new Set();
  const references = new Map<IrUnitId, Set<IrUnitId>>();
  const inspect = (owner: IrUnitId, node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      let symbol = checker.getSymbolAtLocation(node);
      if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
      const target = symbol?.valueDeclaration;
      const targetId = target ? identity.unitIdByDeclaration.get(target) : undefined;
      if (targetId && identity.terminalByUnitId.has(targetId)) {
        const targets = references.get(owner) ?? new Set<IrUnitId>();
        targets.add(targetId);
        references.set(owner, targets);
      }
    }
    ts.forEachChild(node, (child) => inspect(owner, child));
  };
  for (const terminal of identity.inventory.terminalUnits) {
    if (terminal.kind === "module-init") {
      const source = identity.sourceFileBySourceId.get(terminal.sourceId)!;
      for (const statement of moduleInitStatements.get(source) ?? []) inspect(terminal.id, statement);
    } else {
      const declaration = identity.declarationByUnitId.get(terminal.id);
      if (declaration) inspect(terminal.id, declaration);
    }
  }
  // (#7840) A class member runs whenever its class's value is reachable, through any key, which no reference records.
  // (#8336) So do the units that define its fields.
  const members = identity.inventory.terminalUnits.filter(
    (unit) =>
      classInitializerPlacement(unit.kind) || isClassMemberDeclaration(identity.declarationByUnitId.get(unit.id)),
  );
  const early = new Set([
    ...startup.flatMap((plan) => (plan.unitId ? [plan.unitId] : [])),
    ...members.map((unit) => unit.id),
  ]);
  const work = [...early];
  for (let index = 0; index < work.length; index++)
    for (const target of references.get(work[index]!) ?? []) {
      if (!early.has(target)) {
        early.add(target);
        work.push(target);
      }
    }
  return new Set(
    identity.inventory.terminalUnits
      .filter((unit) => unit.kind !== "module-init" && !early.has(unit.id))
      .map((unit) => unit.id),
  );
}

/**
 * A synchronous module may start by assigning literals before any code can observe its bindings.
 * Walk the adapter's evaluation order, stopping at the first possible read, callback or abrupt exit.
 * Only guarded exports (or a Wasm start) keep callers out before that prefix runs. A cycle needs no
 * special treatment: a call from an earlier initializer ends the proof for all remaining modules.
 */
function initializedAtStart(
  identity: IrPlanningIdentityContext,
  startup: readonly IrModuleInitPlan[],
  statements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>,
): ReadonlySet<IrBindingId> {
  const initialized = new Set<IrBindingId>();
  for (const plan of startup) {
    if (!runsAtStartup(plan)) continue;
    const source = identity.sourceFileBySourceId.get(plan.sourceId)!;
    if (
      plan.invocation.target !== "standalone" ||
      (plan.invocation.kind !== "wasm-start" && !moduleEnforcesStartup(plan.invocation)) ||
      plan.prologue ||
      plan.liveSeeds.length ||
      plan.restrictedGlobalConflict ||
      plan.gaps.length ||
      !ts.isExternalModule(source) ||
      holdsBuiltins(source)
    )
      break;
    // Match the actual lowering population too. A computed class key, for instance, can call
    // user code without owning a separate evaluation entry for the key.
    const body = statements.get(source);
    if (!body) break;
    for (const [index, statement] of body.entries()) {
      const step = plan.evaluations[index];
      if (
        step?.kind !== "variable-initializer" ||
        source.statements[step.statementOrdinal] !== statement ||
        !ts.isVariableStatement(statement)
      )
        return initialized;
      const list = statement.declarationList;
      if (
        list.flags & ts.NodeFlags.Using ||
        !(list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) ||
        list.declarations.length !== step.bindingIds.length ||
        !list.declarations.every(literalBindingType)
      )
        return initialized;
      for (const id of step.bindingIds) initialized.add(id);
    }
    if (body.length !== plan.evaluations.length) break;
  }
  return initialized;
}
