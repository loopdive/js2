// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What TypeScript says of a JavaScript text only once a program holds it, of which a parse alone reports nothing. */
import { typeScriptOnlySyntax } from "./typescript-only-syntax.js";
import { createProgram } from "../type-checker.js";
import { ts } from "../ts-api.js";

/** No library and no other file: the program is there for the text's syntax. */
const OPTIONS: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.ESNext };

const programOf = (file: ts.SourceFile): ts.Program =>
  createProgram([file.fileName], OPTIONS, {
    getSourceFile: (name) => (name === file.fileName ? file : undefined),
    getDefaultLibFileName: () => "",
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => name === file.fileName,
    readFile: () => undefined,
  });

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

/** Beside the parse errors no error of the text is known to TypeScript, those included that it leaves to its checker. */
export const checkerAccepts = (file: ts.SourceFile): boolean =>
  !usesTypeScriptSyntax(file) && programOf(file).getSemanticDiagnostics(file).length === 0;
