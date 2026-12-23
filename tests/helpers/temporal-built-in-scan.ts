// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — finds the places where a module of the Temporal library depends on something that the program can replace. Only
// `intrinsics.ts` may name a built-in: it takes each of them once, when the library starts.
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

const isRecordLiteral = (node: ts.Expression): boolean =>
  ts.isParenthesizedExpression(node) ? isRecordLiteral(node.expression) : ts.isObjectLiteralExpression(node);

/** Syntax that calls a method or reads a prototype without naming it. */
function hiddenDependence(node: ts.Node): string | undefined {
  if (ts.isForOfStatement(node) || ts.isSpreadElement(node) || ts.isArrayBindingPattern(node)) return "array iterator";
  if (ts.isForInStatement(node)) return "inherited names";
  if (ts.isRegularExpressionLiteral(node)) return "regular expression";
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) return "promise or generator";
  if (ts.isPropertySignature(node) && node.questionToken) return "field that may be missing";
  if (ts.isTypeReferenceNode(node) && node.typeName.getText() === "Partial") return "field that may be missing";
  if (ts.isAsExpression(node) && isRecordLiteral(node.expression)) return "field that may be missing";
  if (!ts.isBinaryExpression(node)) return undefined;
  if (node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) return "Symbol.hasInstance";
  const isPattern = node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isArrayLiteralExpression(node.left);
  return isPattern ? "array iterator" : undefined;
}

/** The object whose property `node` reads by name. */
function readObject(node: ts.Node): ts.Node | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "prototype" ? undefined : node.expression;
  return ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) ? node.parent : undefined;
}

/** What `node` depends on that a program can change, or undefined. */
function dependence(node: ts.Node, program: ts.Program): string | undefined {
  const checker = program.getTypeChecker();
  const isBuiltIn = (symbol: ts.Symbol | undefined) =>
    symbol?.declarations?.some((declaration) => program.isSourceFileDefaultLibrary(declaration.getSourceFile()));
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const { left } = node;
    const isElement =
      ts.isElementAccessExpression(left) && checker.isArrayType(checker.getTypeAtLocation(left.expression));
    if (isElement) return "element that may be missing";
  }
  const object = readObject(node);
  // Code outside functions runs when the library starts, before the program can replace a method.
  if (object && ts.findAncestor(node, ts.isFunctionLike)) {
    const receiver = checker.getTypeAtLocation(object).getSymbol();
    if (receiver && receiver.flags & ts.SymbolFlags.Class && !isBuiltIn(receiver)) return "public property of a type";
  }
  const isName = ts.isIdentifier(node) && !FIXED.has(node.text) && !ts.isPartOfTypeNode(node);
  return isName && isBuiltIn(checker.getSymbolAtLocation(node)) ? `built-in ${node.text}` : hiddenDependence(node);
}

/** Every such place in `files`, as "file: what: text of the line". */
export function programDependences(files: readonly string[]): string[] {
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
    const visit = (node: ts.Node) => {
      const reason = dependence(node, program);
      if (reason !== undefined) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        places.push(`${basename(file)}: ${reason}: ${source.text.split("\n")[line]!.trim()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return places;
}
