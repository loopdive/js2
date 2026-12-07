// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The select-stage refusals of the Prepared whole-program producer, applied before any body is lowered, so the path
// gives a named refusal instead of compiling a program with code missing.

import { ts } from "../ts-api.js";
import type { IrUnitInventory } from "../shared/contracts/ir-unit-inventory.js";
import { restrictedGlobalLexicalName } from "../shared/script-lexical-names.js";
import { isClassDefinition } from "../shared/class-syntax.js";
import type { IrSourceId } from "./identity.js";
import type { IrPlanningIdentityContext } from "./planning-identity.js";
import { createsFunctionObjects, type DynamicSourceInput } from "./source-dynamic-contracts.js";
import { localExportTargets } from "./module-init-plan.js";
import { exportedDeclarations, localExportSpecifiers } from "./module-exports.js";
import { failureAt, locatedFailure, ownerAt } from "./program/owner.js";
import { exportsCarriers } from "./function-declaration-values.js";
import { classExportRefusal, exportsClassBinding } from "./prepared-class-export-refusals.js";
import { classDefinitionRefusal, classValueRefusal, constructorUnit } from "./prepared-class-refusals.js";
import type { ClassRefusal, ClassValueProgram } from "./prepared-class-refusal-types.js";
import type { PreparedIrProgramFailure, PreparedIrSourceLocation } from "./program/prepared-contracts.js";

/**
 * (#7446) The inventory's own select-stage refusals (`directFailure`).
 * (#7488) A top-level class whose definition runs code: `<module-init>` lowers the script's statements, not its class
 * definitions, so the `extends` expression, a computed key or a decorator would never run.
 * (#7500) A top-level class exported by an `export` modifier, and a local `export { x }` whose `x` has no planned target
 * (`buildIrModuleInitPlan` would record it as an `unresolved-export-target` gap): either crashed after selection.
 * (#7842) Where a class's export is its value (`prepared-class-export-refusals.ts`), neither is refused: its home is the target.
 * (#7840) Then each class whose value the path does not make yet (`prepared-class-refusals.ts`).
 * A class refusal is located at the class's constructor unit, which may be a root support unit; an export refusal at
 * its specifier, since such a file may have no unit at all.
 */
export function preparedSelectRefusal(
  inventory: IrUnitInventory,
  identity: IrPlanningIdentityContext,
  input: Pick<DynamicSourceInput, "checker" | "policy" | "exportCarrierProjection">,
): PreparedIrProgramFailure | undefined {
  const program: ClassValueProgram = {
    checker: input.checker,
    identity,
    functionObjects: createsFunctionObjects(input.policy),
    carrierExports: exportsCarriers(input),
  };
  const classFailure = (node: ts.ClassLikeDeclaration, refusal: ClassRefusal) => {
    const unit = constructorUnit(inventory, identity.classIdByDeclaration.get(node));
    const owner = unit && ownerAt(inventory, unit.id, unit);
    return failureAt(owner, { kind: "unsupported", stage: "select", ...refusal }, "the class's constructor unit");
  };
  for (const unit of inventory.terminalUnits)
    if (unit.directFailure) return locatedFailure({ inventory, derivedUnits: [] }, unit.id, unit.directFailure);
  for (const [sourceId, file] of identity.sourceFileBySourceId) {
    // (#7499) GlobalDeclarationInstantiation precedes every evaluation of the Script, so this refusal comes first among
    // the per-source rules; the inventory's `directFailure` refusals above are reported before it.
    const restricted = restrictedGlobalLexicalName(file);
    if (restricted)
      return failureAt(
        ownerAt(inventory, null, nodeLocation(sourceId, restricted)),
        {
          kind: "unsupported",
          code: "restricted-global-lexical",
          stage: "select",
          detail: `\`${restricted.text}\` is lexically declared in a Script: a SyntaxError at instantiation, which the Prepared path does not raise`,
        },
        `lexical ${restricted.text}`,
      );
    const targets = localExportTargets(file, sourceId, identity);
    // (#7842) A class binding's export is its home where a class's export is its value.
    const exported = exportedDeclarations(file, input.checker);
    for (const statement of file.statements) {
      if (isClassDefinition(statement) && ts.isClassDeclaration(statement)) {
        const refusal = classDefinitionRefusal(statement) ?? classExportRefusal(program, statement);
        if (!refusal) continue;
        return classFailure(statement, refusal);
      }
      const unresolved = localExportSpecifiers(statement)?.find(
        ({ element, localName }) => !targets.has(localName) && !exportsClassBinding(program, exported, element),
      );
      if (unresolved)
        return failureAt(
          ownerAt(inventory, null, nodeLocation(sourceId, unresolved.element)),
          {
            kind: "unsupported",
            code: "export-target-unsupported",
            stage: "select",
            detail: `export ${unresolved.element.name.text} has no local binding the Prepared path plans`,
          },
          `export ${unresolved.element.name.text}`,
        );
    }
    const refused = classValueRefusal(program, file);
    if (refused) return classFailure(refused.node, refused.refusal);
  }
  return undefined;
}

function nodeLocation(sourceId: IrSourceId, node: ts.Node): PreparedIrSourceLocation {
  const file = node.getSourceFile();
  const start = node.getStart(file);
  const { line, character } = file.getLineAndCharacterOfPosition(start);
  return { sourceId, line: line + 1, column: character + 1, declarationStart: start, declarationEnd: node.end };
}
