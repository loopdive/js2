// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — finds functions of the Temporal library that name a built-in or use syntax that calls one. Only `intrinsics.ts` may: it
// takes each of them once, when the library starts. The scan also sees code that no test runs, but not a key that is
// computed or a value of type `any`. Those show at run time (./built-in-trace.ts).
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { TEMPORAL_MODULES } from "./temporal-library.js";

/** Every module that the rule holds for. */
export const RULED_MODULES = TEMPORAL_MODULES.filter((name) => name !== "intrinsics").map((name) =>
  fileURLToPath(new URL(`../../src/stdlib/temporal/${name}.ts`, import.meta.url)),
);

/** An own property of every array and text, and values that no program can change. */
const FIXED = new Set(["length", "Infinity", "undefined"]);

/** Syntax that calls a method or reads a prototype without naming it. */
const HIDDEN_USES = new Map([
  [ts.SyntaxKind.ForOfStatement, "array iterator"],
  [ts.SyntaxKind.SpreadElement, "array iterator"],
  [ts.SyntaxKind.ArrayBindingPattern, "array iterator"],
  [ts.SyntaxKind.ForInStatement, "inherited names"],
  [ts.SyntaxKind.InKeyword, "inherited names"],
  [ts.SyntaxKind.InstanceOfKeyword, "Symbol.hasInstance"],
  [ts.SyntaxKind.RegularExpressionLiteral, "regular expression"],
  [ts.SyntaxKind.AsyncKeyword, "promise"],
  [ts.SyntaxKind.YieldExpression, "generator"],
]);

/** The object whose property `node` names: in `object["name"]`, and in `const { name } = object`. */
function namedOwner(node: ts.Identifier | ts.StringLiteralLike): ts.Node | undefined {
  const { parent } = node;
  if (ts.isElementAccessExpression(parent) && ts.isStringLiteralLike(node)) return parent.expression;
  return ts.isBindingElement(parent) && (parent.propertyName ?? parent.name) === node ? parent.parent : undefined;
}

/** The property or variable that `node` names. */
function namedSymbol(node: ts.Identifier | ts.StringLiteralLike, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (ts.isShorthandPropertyAssignment(node.parent)) return checker.getShorthandAssignmentValueSymbol(node.parent);
  const owner = namedOwner(node);
  if (owner === undefined) return checker.getSymbolAtLocation(node);
  return checker.getTypeAtLocation(owner).getNonNullableType().getProperty(node.text);
}

/** The built-in that `node` uses, or undefined. */
function builtInUse(node: ts.Node, program: ts.Program): string | undefined {
  // Comes first, because it also gives every node its parent.
  const checker = program.getTypeChecker();
  if (ts.isBinaryExpression(node) && /^[{[]/.test(node.left.getText())) return "assignment pattern";
  const isName = (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && !ts.isPartOfTypeNode(node);
  if (!isName || FIXED.has(node.text)) return HIDDEN_USES.get(node.kind);
  const declarations = namedSymbol(node, checker)?.declarations;
  const isBuiltIn = declarations?.some((place) => program.isSourceFileDefaultLibrary(place.getSourceFile()));
  return isBuiltIn ? node.text : undefined;
}

/** Every such place in `files`, as "file: what: text of the line". Code outside functions runs when the library starts. */
export function builtInPlaces(files: readonly string[]): string[] {
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    types: [],
  });
  const places: string[] = [];
  for (const file of files) {
    const source = program.getSourceFile(file)!;
    const visit = (node: ts.Node, isInFunction: boolean) => {
      const what = isInFunction ? builtInUse(node, program) : undefined;
      if (what !== undefined) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        places.push(`${basename(file)}: ${what}: ${source.text.split("\n")[line]!.trim()}`);
      }
      ts.forEachChild(node, (child) => visit(child, isInFunction || ts.isFunctionLike(node)));
    };
    visit(source, false);
  }
  return places;
}
