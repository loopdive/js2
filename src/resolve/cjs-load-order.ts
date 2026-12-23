// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) Which CommonJS files an ES module graph may evaluate as modules instead of on demand. ES modules run in the
// order they are first imported, before their importers. That is also the order in which Node loads a file as long as
// every `require` on the way to it is the first thing its file does. Such a file keeps its declarations at the top
// level, where the Prepared path lowers more of them than inside a loader's function: color-convert, base64-js and
// kind-of compile only so (measurements in the issue).

import { extractRequireSpecifier } from "../cjs-rewrite.js";
import { moduleDeclares } from "../ir/modules/module-declares.js";
import { ts } from "../ts-api.js";

/** One file of the graph and the files it loads, in the order it imports them. */
export interface LoadedModule {
  readonly source: ts.SourceFile;
  readonly isCommonJs: boolean;
  /** `leading`: the file loads it before it does anything else, but for leading requires. */
  readonly loads: readonly { readonly target: string; readonly leading: boolean }[];
}

/** The specifiers a CommonJS file requires before any other effect. */
export function leadingRequires(source: ts.SourceFile): ReadonlySet<string> {
  const specifiers = new Set<string>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) || isDirective(statement)) continue;
    if (!ts.isVariableStatement(statement)) break;
    for (const { name, initializer } of statement.declarationList.declarations) {
      const specifier = initializer ? extractRequireSpecifier(initializer) : null;
      if (specifier === null) return specifiers;
      specifiers.add(specifier);
      // A binding pattern may call a getter.
      if (!ts.isIdentifier(name)) return specifiers;
    }
  }
  return specifiers;
}

const isDirective = (statement: ts.Statement): boolean =>
  ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);

function returns(node: ts.Node): boolean {
  if (ts.isReturnStatement(node)) return true;
  return !ts.isFunctionLike(node) && ts.forEachChild(node, returns) === true;
}

/** Whether the file's text can stand at the top level of an ES module, beside the names a loader declares there. */
function fitsTopLevel(source: ts.SourceFile): boolean {
  return (
    !moduleDeclares(source, "require", false) &&
    !moduleDeclares(source, "module", false) &&
    !moduleDeclares(source, "exports", true) &&
    !source.statements.some(returns)
  );
}

/** The CommonJS files that Node loads exactly where the ES module graph of `entry` evaluates them. */
export function modulesLoadedInOrder(entry: string, modules: ReadonlyMap<string, LoadedModule>): ReadonlySet<string> {
  const inOrder = new Set<string>();
  const visited = new Set<string>();
  const isOnCycle = (file: string): boolean => {
    const seen = new Set<string>();
    const reaches = (from: string): boolean =>
      modules.get(from)!.loads.some(({ target }) => {
        if (target === file) return true;
        if (seen.has(target)) return false;
        seen.add(target);
        return reaches(target);
      });
    return reaches(file);
  };
  /** Visits in evaluation order. `loaded`: the importer loads the file as soon as it is evaluated. */
  const visit = (file: string, loaded: boolean): void => {
    if (visited.has(file)) return;
    visited.add(file);
    const { source, isCommonJs, loads } = modules.get(file)!;
    if (isCommonJs && loaded && fitsTopLevel(source) && !isOnCycle(file)) inOrder.add(file);
    // An ES module has loaded its imports before it runs. A file loaded on demand ends the order for those after it.
    let ordered = !isCommonJs || inOrder.has(file);
    for (const { target, leading } of loads) {
      visit(target, ordered && leading);
      ordered &&= !isCommonJs || !modules.get(target)!.isCommonJs || inOrder.has(target);
    }
  };
  visit(entry, true);
  return inOrder;
}
