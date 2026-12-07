// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7500, #7842) The select-stage refusals of a class export on the Prepared whole-program path. Where classes are
 * values and the program's exports are carrier globals, a class's export is its binding's home (`exportsAsValue`):
 * `export class`, `export default class` and a local `export { C }` are admitted. Elsewhere an exported class is
 * refused by name, and `export default C`, the export of an expression's value, is refused everywhere.
 */
import { ts } from "../ts-api.js";
import { classDisplayName } from "../shared/class-syntax.js";
import { hasExportModifier } from "../shared/declaration-modifiers.js";
import { exportedDeclarations, isClassValueDeclaration } from "./function-declaration-values.js";
import type { ClassRefusal, ClassValueProgram } from "./prepared-class-refusals.js";

/**
 * Whether a class's export is its value: where classes are values, the exports are carrier globals, and the program
 * has one source (another may be a module whose export is not the entry's).
 */
export function exportsClassValues(program: ClassValueProgram): boolean {
  return program.functionObjects && program.carrierExports && program.identity.sourceFileBySourceId.size === 1;
}

/** The local names of `file` whose `export { … }` is a class binding's home, where a class's export is its value. */
export function exportedClassNames(program: ClassValueProgram, file: ts.SourceFile): ReadonlySet<string> {
  if (!exportsClassValues(program)) return new Set();
  const classes = [...exportedDeclarations(file, program.checker)].filter(isClassValueDeclaration);
  return new Set(classes.flatMap((node) => node.name?.text ?? []));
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
