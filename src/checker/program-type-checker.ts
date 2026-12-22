// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8526) The one place that takes a program's type checker, for Scripts TypeScript 5.9.3 crashes on.
 *
 * In a JS Script `o[Symbol.iterator] = function () { this.i = 0; }` declares a member of `o` whose name the checker
 * computes later. To do so it reads the members of that symbol's `parent`, which the binder takes from the enclosing
 * container. A Script file has no symbol (a module has one), so the checker throws "Cannot read properties of
 * undefined (reading 'flags')" at the function, its assignment or its `this.i`, and `tsc --checkJs` throws too.
 *
 * So such a member gets a parent without members before the first question, which is what a module's answers there.
 * TypeScript 7.0.2 does not crash: this module goes with TypeScript 5.
 */
import { ts } from "../frontend/typescript.js";

/** `ts.Symbol` with the binder's internal link to the symbol that contains it. */
type BoundSymbol = ts.Symbol & { parent?: ts.Symbol };

/** The binder's name for a member whose key the checker computes (`InternalSymbolName.Computed`). */
const COMPUTED_NAME = "__computed";

/** `program`'s checker. It binds every file, so the members to complete exist when it returns. */
export function programTypeChecker(program: ts.Program): ts.TypeChecker {
  const checker = program.getTypeChecker();
  for (const file of program.getSourceFiles()) if (isJsScript(file)) completeComputedMembers(file);
  return checker;
}

const symbolOf = (node: ts.Node): BoundSymbol | undefined => (node as { readonly symbol?: BoundSymbol }).symbol;

const isJsScript = (file: ts.SourceFile): boolean =>
  (file.flags & ts.NodeFlags.JavaScriptFile) !== 0 && symbolOf(file) === undefined;

/** A function or a class is a container with a symbol, so no member inside one lacks its parent. */
function completeComputedMembers(file: ts.SourceFile): void {
  let parent: ts.Symbol | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    const symbol = symbolOf(node);
    if (symbol?.escapedName === COMPUTED_NAME && "parent" in symbol && symbol.parent === undefined)
      symbol.parent = parent ??= withoutMembers(symbol, file);
    ts.forEachChild(node, visit);
  };
  visit(file);
}

/** A symbol of `like`'s class for `file` itself. */
const withoutMembers = (like: ts.Symbol, file: ts.SourceFile): ts.Symbol =>
  Object.assign(Object.create(Object.getPrototypeOf(like)) as ts.Symbol, {
    flags: ts.SymbolFlags.None,
    escapedName: file.fileName as ts.__String,
    declarations: [file],
  });
