// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The [[SourceText]] a source function's object keeps (§20.2.3.5), for each kind of function. */
import { NATIVE_FUNCTION_SOURCE } from "../../shared/contracts/native-function-source.js";
import { markedText, suppliedText } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { holdsBuiltins } from "../realm-library/program-parts.js";
import type { FunctionObjectName, FunctionObjectSource } from "./function-object-lowering.js";

/** The modifiers in front of a definition that are no part of its text. */
const OUTSIDE_DEFINITION: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ExportKeyword,
  ts.SyntaxKind.DefaultKeyword,
  ts.SyntaxKind.StaticKeyword,
]);

/** Where the text of `fn` starts: at its first token after `static`, `export` and `default`. */
function definitionStart(fn: FunctionObjectSource): number {
  const modifiers = ts.getModifiers(fn)?.filter(({ kind }) => OUTSIDE_DEFINITION.has(kind)) ?? [];
  if (modifiers.length === 0) return fn.getStart();
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, fn.getSourceFile().text);
  scanner.resetTokenState(modifiers.at(-1)!.end);
  scanner.scan();
  return scanner.getTokenStart();
}

/**
 * The text `fn` keeps, or `undefined` where the compiler has none that is the program's: `fn` is synthetic, or
 * TypeScript whose types were erased. A function of a realm library is a built-in, whose text is a NativeFunction's.
 * A dynamic function's declaration stands under the `name` it is given (#7487).
 */
export function functionSourceTextOf(fn: FunctionObjectSource, name: FunctionObjectName): string | undefined {
  if (fn.pos < 0 || !(fn.flags & ts.NodeFlags.JavaScriptFile)) return undefined;
  const file = fn.getSourceFile();
  if (holdsBuiltins(file)) return NATIVE_FUNCTION_SOURCE;
  const slice = (start: number, end: number) => suppliedText(file, start, end);
  const start = definitionStart(fn);
  if (!ts.isFunctionDeclaration(fn) || !fn.name || typeof name !== "string" || name === fn.name.text)
    return slice(start, fn.end);
  return (
    markedText(file.text.slice(start, fn.end)) ?? slice(start, fn.name.getStart()) + name + slice(fn.name.end, fn.end)
  );
}
