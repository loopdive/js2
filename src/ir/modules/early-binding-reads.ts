// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8828, #9042) The bindings of a module graph that code may read before their module has run. On an import cycle a
 * module runs while modules it imports have not run yet, and it can already call their functions (§16.2.1.6.4
 * InitializeEnvironment creates those at link time).
 *
 * Early code is what the references of the modules that ran before lead to: their top-level code, and every function
 * declaration that code names, directly or through another one. A function expression counts where it is written. A
 * module that imports itself can also read its own bindings early, under an import's spelling, which the proofs over
 * its own names (`scriptVarReadsFollowInitializer`) miss.
 */
import { ts } from "../../ts-api.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { isResolvedBinding } from "./export-resolution.js";
import type { ModuleExports } from "./module-export-resolution.js";

type Exports = Pick<
  ModuleExports,
  "importedDeclaration" | "namespaceMember" | "readsNamespaceObject" | "exportedNames" | "resolve"
>;

/** The declarations of `sourceFiles`, which are in evaluation order, that may be read early. */
export function bindingsReadEarly(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  moduleExports: Exports,
): ReadonlySet<ts.Declaration> {
  const early = new Set<ts.Declaration>();
  const entered = new Set<ts.FunctionDeclaration>();
  const ran = new Set<ts.SourceFile>();
  for (const source of sourceFiles) {
    const pending = source.statements.filter((statement): boolean => !ts.isFunctionDeclaration(statement)) as ts.Node[];
    const add = (declarations: readonly ts.Declaration[] | undefined, imported: boolean): void => {
      for (const declaration of declarations ?? []) {
        const owner = declaration.getSourceFile();
        if (!ran.has(owner) && (imported || owner !== source)) early.add(declaration);
        if (!ts.isFunctionDeclaration(declaration) || entered.has(declaration)) continue;
        entered.add(declaration);
        pending.push(declaration);
      }
    };
    for (let next = pending.pop(); next; next = pending.pop()) visitReads(checker, moduleExports, next, add);
    ran.add(source);
  }
  return early;
}

/** Hand each value reference under `root` to `add`: the declarations it reads, and whether an import names them. */
function visitReads(
  checker: ts.TypeChecker,
  moduleExports: Exports,
  root: ts.Node,
  add: (declarations: readonly ts.Declaration[] | undefined, imported: boolean) => void,
): void {
  const addExport = (module: ts.SourceFile, name: string): void => {
    const exported = moduleExports.resolve(module, name);
    if (isResolvedBinding(exported)) add([exported], true);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isValueReference(node)) {
      const symbol = identifierValueSymbol(checker, node);
      const imported = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
      const declaration = imported ? moduleExports.importedDeclaration(symbol) : undefined;
      // A namespace read as an object may answer every export.
      const module = declaration && ts.isSourceFile(declaration) ? declaration : undefined;
      if (!module) add(imported ? declaration && [declaration] : symbol?.declarations, imported);
      else if (moduleExports.readsNamespaceObject(node))
        for (const name of moduleExports.exportedNames(module)) addExport(module, name);
    } else if (ts.isPropertyAccessExpression(node)) {
      const member = moduleExports.namespaceMember(node);
      if (member && isResolvedBinding(member)) add([member], true);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
}
