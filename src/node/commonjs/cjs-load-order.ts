// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) Which CommonJS files an ES module graph may evaluate as modules instead of on demand. ES modules run in the
// order they are first imported, before their importers. That is also the order in which Node loads a file as long as
// every `require` on the way to it is the first thing its file does. Such a file keeps its declarations at the top
// level, where the Prepared path lowers more of them than inside a loader's function: color-convert, base64-js and
// kind-of compile only so (measurements in the issue). A file whose code no other module can tell from code that runs
// at another time (`cjs-leading-code.ts`) has any order.

import { wrapperNames } from "./cjs-wrapper-names.js";
import { everyReturn } from "../../shared/function-returns.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { bindingNames } from "../../resolve/module-specifiers.js";

/** One file of the graph and the files it loads, in the order it imports them. */
export interface LoadedModule {
  readonly source: ts.SourceFile;
  readonly isCommonJs: boolean;
  /** `leading`: the file loads it before it does anything else, but for leading requires. */
  readonly loads: readonly { readonly target: string; readonly leading: boolean }[];
  /** A CommonJS file whose own code may run at any time. */
  readonly isTimeless: boolean;
}

/** No return owned by Node's wrapper is legal in an ES module body. */
export function hasNoWrapperReturn(source: ts.SourceFile): boolean {
  return !source.text.includes("return") || everyReturn(source, () => false);
}

/**
 * Whether two declarations of the file share a name in a way a module does not allow: a function's name is a lexical
 * one at the top level of a module, and a variable in a function.
 */
function repeatsFunctionName(source: ts.SourceFile): boolean {
  const names = source.statements.flatMap((s) => (ts.isFunctionDeclaration(s) && s.name ? [s.name.text] : []));
  const functions = new Set(names);
  const repeats = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node)) return false;
    if (ts.isVariableDeclarationList(node) && isVarDeclarationList(node)) {
      const variables = new Set<string>();
      for (const { name } of node.declarations) bindingNames(name, variables);
      if ([...variables].some((name) => functions.has(name))) return true;
    }
    return ts.forEachChild(node, repeats) === true;
  };
  return names.length > 0 && (functions.size < names.length || repeats(source));
}

/** Whether the file's text can stand at the top level of an ES module, beside the names a loader declares there. */
function fitsTopLevel(source: ts.SourceFile): boolean {
  const { declared, replaced } = wrapperNames(source);
  return (
    !declared.has("require") &&
    !replaced.has("require") &&
    !replaced.has("module") &&
    !source.text.includes("__cjs_load") &&
    !source.statements.some((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === "exports") &&
    hasNoWrapperReturn(source) &&
    !repeatsFunctionName(source)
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
  const timeless = new Map<string, boolean>();
  /** Whether the file and all that its code loads may run at any time. */
  const isTimeless = (file: string): boolean => {
    let known = timeless.get(file);
    if (known === undefined) {
      const module = modules.get(file)!;
      // Until it is known: a cycle has an order.
      timeless.set(file, false);
      known =
        module.isTimeless &&
        fitsTopLevel(module.source) &&
        !isOnCycle(file) &&
        module.loads.every(({ target, leading }) => !leading || isTimeless(target));
      timeless.set(file, known);
    }
    return known;
  };
  /** Visits in evaluation order. `loaded`: the importer loads the file as soon as it is evaluated. */
  const visit = (file: string, loaded: boolean): void => {
    if (visited.has(file)) return;
    visited.add(file);
    const module = modules.get(file)!;
    const { isCommonJs, loads } = module;
    if (isTimeless(file) || (isCommonJs && loaded && fitsTopLevel(module.source) && !isOnCycle(file)))
      inOrder.add(file);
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
