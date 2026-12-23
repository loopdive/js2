// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 (#8053 PR B) — program-level certification of the standalone DOM
// capability (#4576 dom@1, #4577 dom-interaction@1). Selection, lowering and
// codegen planning consume one node-identity plan without importing either
// codegen or the JavaScript runtime. Authority comes from the checker
// (`dom-handle-family.ts`), the #8156 operation table
// (`dom-operation-census.ts`) and storage provenance
// (`dom-slot-provenance.ts`), never from source names.

import { ts } from "../../ts-api.js";
import { buildIrUnitInventory, terminalIrUnitsForSource } from "../identity.js";
import {
  DOM_CAPABILITY_IMPORT_NAMES,
  DOM_INTERACTION_IMPORT_NAMES,
} from "../../shared/contracts/dom-capability-ops.js";
import type { IrStandaloneDomCapabilityPlan } from "./dom-capability-plan.js";
import { certifyDomOperations, collectedDomInteractionMode } from "./dom-operation-census.js";
import { boundIdentifiers, certifyDomModuleSlots } from "./dom-slot-provenance.js";

export { conditionRequiresDocumentPresence } from "./dom-operation-census.js";

/**
 * #4577 publishes an interaction source as one atomic component, and its
 * callback dispatcher census walks top-level function bodies only. A source
 * with any other terminal (a class member, a nested declaration) or a
 * bodiless declaration is outside that closed component. The unit inventory is
 * the frontend's own terminal census, so this reads it instead of re-walking.
 */
function interactionComponentIsClosed(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]): boolean {
  const inventory = buildIrUnitInventory(sourceFiles, { entrySource: sourceFiles[0]!, checker });
  return sourceFiles.every((sourceFile) => {
    const terminals = terminalIrUnitsForSource(inventory, sourceFile);
    const functions = terminals.filter(({ observedKind }) => observedKind === "function").length;
    return (
      terminals.every(({ observedKind }) => observedKind !== "class-member") &&
      functions === sourceFile.statements.filter(ts.isFunctionDeclaration).length
    );
  });
}

const DOM_IMPORT_NAMES: ReadonlySet<string> = new Set([
  ...DOM_CAPABILITY_IMPORT_NAMES,
  ...DOM_INTERACTION_IMPORT_NAMES,
]);

/** The names a top-level statement binds in its module scope. */
function topLevelBindingNames(statement: ts.Statement): readonly string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(({ name }) => boundIdentifiers(name).map(({ text }) => text));
  }
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    return [
      ...(clause?.name ? [clause.name.text] : []),
      ...(bindings && ts.isNamespaceImport(bindings) ? [bindings.name.text] : []),
      ...(bindings && ts.isNamedImports(bindings) ? bindings.elements.map(({ name }) => name.text) : []),
    ];
  }
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement)
  ) {
    return statement.name && ts.isIdentifier(statement.name) ? [statement.name.text] : [];
  }
  return [];
}

/**
 * The provider imports are keyed by name next to the source's own
 * declarations: `function Node_appendChild()` displaces the import and the
 * binary fails provider validation. Every top-level binding spelled like a
 * provider import refuses the plan, so certification does not depend on which
 * namespace a backend happens to key by name.
 */
function occupiesDomImportName(sourceFiles: readonly ts.SourceFile[]): boolean {
  return sourceFiles.some(({ statements }) =>
    statements.some((statement) => topLevelBindingNames(statement).some((name) => DOM_IMPORT_NAMES.has(name))),
  );
}

/**
 * Build the DOM plan for one program. The ordinary pipeline passes its one
 * source; `sourceFiles[0]` is the entry. An interaction plan is one closed
 * component: an unprovable slot refuses it. A dom@1 plan keeps such a slot in
 * ordinary storage instead.
 */
export function certifyIrStandaloneDomProgram(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
): IrStandaloneDomCapabilityPlan | undefined {
  if (occupiesDomImportName(sourceFiles)) return undefined;
  const census = certifyDomOperations(checker, sourceFiles);
  const requiresInteraction = census ? collectedDomInteractionMode(census) : undefined;
  if (census === undefined || requiresInteraction === undefined) return undefined;
  if (requiresInteraction && !interactionComponentIsClosed(checker, sourceFiles)) return undefined;
  const moduleBinding = certifyDomModuleSlots(checker, sourceFiles, census, requiresInteraction);
  if (!moduleBinding) return undefined;
  return Object.freeze({
    sourceFiles: Object.freeze([...sourceFiles]),
    imports: census.imports,
    requiresInteraction,
    operation: (node: ts.Node) => census.operations.get(node),
    moduleBinding,
  });
}
