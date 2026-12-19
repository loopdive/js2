// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 (#8053 PR B) — program-level certification of the standalone DOM
// capability (#4576 dom@1, #4577 dom-interaction@1). Selection, lowering and
// codegen planning consume one node-identity plan without importing either
// codegen or the JavaScript runtime. Authority comes from the checker
// (`dom-handle-family.ts`), the #8156 operation table
// (`dom-operation-census.ts`) and storage provenance
// (`dom-slot-provenance.ts`), never from source names.

import { ts } from "../ts-api.js";
import { buildIrUnitInventory, terminalIrUnitsForSource } from "./identity.js";
import type { DomCapabilityImportName } from "../shared/contracts/dom-capability-ops.js";
import {
  certifyDomOperations,
  collectedDomInteractionMode,
  type IrStandaloneDomOperation,
} from "./dom-operation-census.js";
import { certifyDomModuleSlots, type DomModuleBindingCertifier } from "./dom-slot-provenance.js";

/** The plan's surface: consumers read operations through `operation(node)`. */
export type { IrStandaloneDomOperation };

/**
 * Closed capability plan over one program's sources. `operation(node)` accepts
 * only nodes of `sourceFiles`; callers must not re-derive authorization from
 * names or checker types after this plan has been built.
 */
export interface IrStandaloneDomCapabilityPlan {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly imports: ReadonlySet<DomCapabilityImportName>;
  /** True only for the complete two-import interaction extension. */
  readonly requiresInteraction: boolean;
  operation(node: ts.Node): IrStandaloneDomOperation | undefined;
  /**
   * Certify a nullable DOM module slot by provenance: the declaration's null
   * initializer, or `writeValue` when it is null or a certified producer result.
   */
  readonly moduleBinding: DomModuleBindingCertifier;
}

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
