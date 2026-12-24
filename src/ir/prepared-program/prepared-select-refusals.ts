// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The select-stage refusals of the Prepared whole-program producer, applied before any body is lowered, so the path
// gives a named refusal instead of compiling a program with code missing.

import { ts } from "../../ts-api.js";
import type { IrUnitInventory } from "../../shared/contracts/ir-unit-inventory.js";
import { restrictedGlobalLexicalName } from "../../shared/script-lexical-names.js";
import { isClassValueDeclaration } from "../functions/function-declaration-values.js";
import { programModuleOf } from "../modules/module-export-resolution.js";
import { localExportSpecifiers, localExportTargets } from "../modules/module-init-plan.js";
import { nodeLocation } from "../planning-identity.js";
import { failureAt, locatedFailure, ownerAt } from "../program/owner.js";
import {
  classDefinitionRefusal,
  classValueRefusal,
  constructorUnit,
  type ClassRefusal,
  type ClassValueProgram,
} from "../classes/prepared-class-refusals.js";
import type { PreparedIrProgramFailure } from "../program/prepared-contracts.js";

/**
 * (#7446) The inventory's own select-stage refusals (`directFailure`).
 * (#7488) A top-level class whose definition runs code: `<module-init>` lowers the script's statements, not its class
 * definitions, so the `extends` expression, a computed key or a decorator would never run.
 * (#7500) A local `export { x }` whose `x` has no planned target (`buildIrModuleInitPlan` would record it as an
 * `unresolved-export-target` gap), which crashed after selection.
 * (#7840) Then each class whose value the path does not make yet (`prepared-class-refusals.ts`).
 * A class refusal is located at the class's constructor unit, which may be a root support unit; an export refusal at
 * its specifier, since such a file may have no unit at all.
 */
export function preparedSelectRefusal(
  inventory: IrUnitInventory,
  program: ClassValueProgram & {
    readonly scriptEntry?: ts.SourceFile;
    /** The sources the per-source rules are asked of; absent: all. */
    readonly asked?: ReadonlySet<ts.SourceFile>;
  },
): PreparedIrProgramFailure | undefined {
  const { identity } = program;
  const classFailure = (node: ts.ClassLikeDeclaration, refusal: ClassRefusal) => {
    const unit = constructorUnit(inventory, identity.classIdByDeclaration.get(node));
    const owner = unit && ownerAt(inventory, unit.id, unit);
    return failureAt(owner, { kind: "unsupported", stage: "select", ...refusal }, "the class's constructor unit");
  };
  for (const unit of inventory.terminalUnits)
    if (unit.directFailure) return locatedFailure({ inventory, derivedUnits: [] }, unit.id, unit.directFailure);
  const moduleOf = programModuleOf(program.checker, [...identity.sourceFileBySourceId.values()]);
  for (const [sourceId, file] of identity.sourceFileBySourceId) {
    if (program.asked?.has(file) === false) continue;
    // (#7499) GlobalDeclarationInstantiation precedes every evaluation of the Script, so this refusal comes first among
    // the per-source rules; the inventory's `directFailure` refusals above are reported before it.
    const restricted = restrictedGlobalLexicalName(file);
    // A standalone Script with a real startup unit raises the error in that unit.
    if (
      restricted &&
      !(program.functionObjects && file === program.scriptEntry && identity.moduleInitUnitIdBySourceFile.has(file))
    )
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
    // (#8825) A class's target is its home, which `classValueRefusal` answers for.
    const classes = new Set(file.statements.filter(isClassValueDeclaration).map(({ name }) => name?.text));
    for (const statement of file.statements) {
      if (isClassValueDeclaration(statement)) {
        const refusal = classDefinitionRefusal(statement);
        if (!refusal) continue;
        return classFailure(statement, refusal);
      }
      const unresolved = localExportSpecifiers(statement)?.find(({ localName, indirect }) =>
        indirect
          ? moduleOf(indirect.moduleSpecifier) === undefined
          : !targets.has(localName) && !classes.has(localName),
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
