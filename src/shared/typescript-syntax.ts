// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Syntax that is only TypeScript's, of which the parse of a JavaScript text reports nothing. */
import { typeScriptOnlySyntax } from "./typescript-only-syntax.js";
import { ts } from "../ts-api.js";

/** What TypeScript's parser reads in JavaScript and its program does not report, or JavaScript does not have yet. */
const isSilentlyRead = (node: ts.Node): boolean =>
  ts.isJsxElement(node) ||
  ts.isJsxSelfClosingElement(node) ||
  ts.isJsxFragment(node) ||
  ts.isDecorator(node) ||
  ts.isNamespaceExportDeclaration(node) ||
  node.kind === ts.SyntaxKind.AccessorKeyword ||
  ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.exclamationToken !== undefined) ||
  (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === "this") ||
  ts.forEachChild(node, isSilentlyRead) === true;

/** TypeScript's own syntax, such as a type annotation or an `enum`, which its parser accepts in JavaScript too. */
export const usesTypeScriptSyntax = (file: ts.SourceFile): boolean =>
  isSilentlyRead(file) || typeScriptOnlySyntax(file).some(({ code }) => code >= 8000 && code < 9000);
