// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7500, #7842) The select-stage refusals of a class export on the Prepared whole-program path. Where classes are
 * values and the program's exports are carrier globals, a class's export is its binding's home (`exportsAsValue`):
 * `export class`, `export default class` and a local `export { C }` are admitted. Elsewhere an exported class is
 * refused by name, and `export default C`, the export of an expression's value, is refused everywhere.
 */
import { ts } from "../ts-api.js";
import { classDisplayName, isClassValueDeclaration } from "../shared/class-syntax.js";
import { hasExportModifier } from "../shared/declaration-modifiers.js";
import { exportSpecifierDeclaration } from "./module-exports.js";
import type { ClassRefusal, ClassValueProgram } from "./prepared-class-refusal-types.js";

/**
 * Whether a class's export is its value: where classes are values, the exports are carrier globals, and the program
 * has one source (another may be a module whose export is not the entry's).
 */
function exportsClassValues(program: ClassValueProgram): boolean {
  return program.functionObjects && program.carrierExports && program.identity.sourceFileBySourceId.size === 1;
}

/**
 * Whether a local export specifier exports a class binding's home: it names a class its source exports as a value
 * (`exported`, `exportedDeclarations`), where a class's export is its value.
 */
export function exportsClassBinding(
  program: ClassValueProgram,
  exported: ReadonlySet<ts.Declaration>,
  element: ts.ExportSpecifier,
): boolean {
  const declaration = exportsClassValues(program) ? exportSpecifierDeclaration(element, program.checker) : undefined;
  return declaration !== undefined && exported.has(declaration) && isClassValueDeclaration(declaration);
}

/** A class declaration the `export` modifier exports, where its export is not its value. */
export function classExportRefusal(program: ClassValueProgram, node: ts.ClassDeclaration): ClassRefusal | undefined {
  return hasExportModifier(node) && !exportsClassValues(program)
    ? {
        code: "class-export-unsupported",
        detail: `class ${classDisplayName(node)} is exported where its export is not its value (carrier exports, one source)`,
      }
    : undefined;
}

/**
 * `export default C` of a class binding (`reads`): the export of an expression's value, which the Prepared path makes
 * for no binding (`export default f` neither); `export { C as default }` exports the binding.
 */
export function exportDefaultRefusal(
  node: ts.ClassLikeDeclaration,
  reads: readonly ts.Node[],
): ClassRefusal | undefined {
  const name = classDisplayName(node);
  return reads.some((read) => ts.isExportAssignment(read.parent))
    ? {
        code: "class-export-unsupported",
        detail: `class ${name} is exported by \`export default ${name}\`, an expression's value the Prepared path does not export`,
      }
    : undefined;
}
