// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8526) The one place that takes a program's type checker, for JS files TypeScript 5.9.3 crashes on.
 *
 * In JS, `o[Symbol.iterator] = function () { this.i = 0; }` declares a member of `o` whose name the checker computes
 * later. To do so it reads the members of that symbol's `parent`, which the binder takes from the enclosing container.
 * A container without a symbol leaves none: a Script file, a CommonJS file up to its first `module.exports = …`, a
 * class's static block. The checker then throws "Cannot read properties of undefined (reading 'flags')" at the
 * function, its assignment or its `this.i`, and `tsc --checkJs` throws too.
 *
 * So such a member gets a parent without members before the first question, which is what a module's answers there.
 * TypeScript 7.0.2 does not crash: this module goes with TypeScript 5.
 *
 * (#9323) The checker knows the call `import.defer(x)` and fails an assertion when asked about its `import.defer`, where
 * it answers `any` for the `import` of `import(x)`. It gets the same answers here.
 */
import { isImportExpression } from "../shared/import-calls.js";
import { isJavaScriptSyntax } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";
import type { SourceProgram } from "./source-program.js";

/** `ts.Symbol` with the binder's internal link to the symbol that contains it. */
type BoundSymbol = ts.Symbol & { parent?: ts.Symbol };

/** The binder's name for a member whose key the checker computes (`InternalSymbolName.Computed`). */
const COMPUTED_NAME = "__computed";

/** `program`'s checker. It binds every file, so the members to complete exist when it returns. */
export function programTypeChecker(program: SourceProgram): ts.TypeChecker {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles();
  for (const file of files) if (isJavaScriptSyntax(file)) completeComputedMembers(file);
  if (files.some((file) => !file.isDeclarationFile && /\bdefer\b/.test(file.text))) answerDeferCallees(checker);
  return checker;
}

/** Answers what `checker` fails on: the type, the symbol and the signature of an import call's callee. */
function answerDeferCallees(checker: ts.TypeChecker): void {
  const { getTypeAtLocation, getSymbolAtLocation, getResolvedSignature } = checker;
  const isCallee = (node: ts.Node): boolean =>
    ts.isMetaProperty(node) && isImportExpression(node.parent) && node.parent.expression === node;
  checker.getTypeAtLocation = (node) => (isCallee(node) ? checker.getAnyType() : getTypeAtLocation(node));
  checker.getSymbolAtLocation = (node) => (isCallee(node) ? undefined : getSymbolAtLocation(node));
  checker.getResolvedSignature = (call, ...rest) =>
    isCallee((call as ts.CallExpression).expression) ? undefined : getResolvedSignature(call, ...rest);
}

/** Gives every computed member of `file` that lacks a parent one, the same for all. No recursion: `a + b + …` is deep. */
function completeComputedMembers(file: ts.SourceFile): void {
  let parent: ts.Symbol | undefined;
  const pending: ts.Node[] = [file];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const { symbol } = node as { readonly symbol?: BoundSymbol };
    if (symbol?.escapedName === COMPUTED_NAME && "parent" in symbol && symbol.parent === undefined)
      symbol.parent = parent ??= withoutMembers(symbol, file);
    ts.forEachChild(node, (child) => void pending.push(child));
  }
}

/** A symbol of `like`'s class for `file` itself. */
const withoutMembers = (like: ts.Symbol, file: ts.SourceFile): ts.Symbol =>
  Object.assign(Object.create(Object.getPrototypeOf(like)) as ts.Symbol, {
    flags: ts.SymbolFlags.None,
    escapedName: file.fileName as ts.__String,
    declarations: [file],
  });
