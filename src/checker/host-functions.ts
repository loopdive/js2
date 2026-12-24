// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9018) The functions a host calls, whose types are the interface of the module: `f(x: number): boolean` takes an f64
 * and answers an i32. Inside the module such a type is a hint like any other. So a function of numbers and Booleans gets
 * an entry for the host: `function f$host(x: number): boolean { return !!f(+x); }`, which the module exports as `f`.
 */
import { forEachChild, ts } from "../ts-api.js";
import { adoptNode, parsedStatement, replaceNodes } from "./js-variable-split.js";
import type { SourceEdits } from "./source-edits.js";

/** An entry for the host, and the function it stands before. */
interface HostEntry {
  readonly fn: ts.FunctionDeclaration;
  readonly text: string;
}

export interface HostFunctions {
  /** The functions that keep their types. */
  readonly typed: readonly ts.Node[];
  readonly entries: readonly HostEntry[];
}

/** The functions `entry` exports, also those it has from another module. */
export function hostFunctions(
  checker: ts.TypeChecker,
  entry: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): HostFunctions {
  const module = checker.getSymbolAtLocation(entry);
  const typed: ts.Node[] = [];
  const entries: HostEntry[] = [];
  for (const exported of module ? checker.getExportsOfModule(module) : []) {
    const isAlias = (exported.flags & ts.SymbolFlags.Alias) !== 0;
    const fn = (isAlias ? checker.getAliasedSymbol(exported) : exported).valueDeclaration;
    if (!fn || !ts.isFunctionDeclaration(fn)) continue;
    const text = fn.getSourceFile() === entry ? hostEntry(checker, fn, exported.name, sources) : undefined;
    if (text) entries.push({ fn, text });
    else typed.push(fn);
  }
  return { typed, entries };
}

/** Takes the exports away that the entries replace. */
export function dropReplacedExports(entry: ts.SourceFile, { entries }: HostFunctions, edits: SourceEdits): void {
  const names = new Set(entries.map(({ fn }) => fn.name!.text));
  for (const { fn } of entries) for (const modifier of fn.modifiers ?? []) edits.add(modifier, { kind: "drop" });
  for (const statement of entry.statements) {
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier || !statement.exportClause) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements)
      if (names.has((element.propertyName ?? element.name).text)) edits.add(element, { kind: "drop" });
  }
}

export function appendHostEntries(file: ts.SourceFile, { entries }: HostFunctions): void {
  const added = entries.flatMap(({ fn, text }) => {
    const { statements } = parsedStatement(`{ ${text} }`, false) as ts.Block;
    return statements.map((statement) => adoptNode(statement, fn.name!, file));
  });
  replaceNodes(file, "statements", [...file.statements, ...added]);
}

/** What an entry makes of a value of the type, by its text. */
const CONVERSIONS: Readonly<Record<string, string>> = { number: "+", boolean: "!!", void: "" };

/** The entry for `fn` that the module exports as `name`, or `undefined` where its own types serve, or have no entry. */
function hostEntry(
  checker: ts.TypeChecker,
  fn: ts.FunctionDeclaration,
  name: string,
  sources: readonly ts.SourceFile[],
): string | undefined {
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature || !fn.name || !fn.body || fn.asteriskToken || fn.typeParameters) return undefined;
  const result = checker.typeToString(checker.getReturnTypeOfSignature(signature));
  const parameters = fn.parameters.map((parameter) => {
    const { name: binding, type, initializer, questionToken, dotDotDotToken } = parameter;
    if (!ts.isIdentifier(binding) || !type || initializer || questionToken || dotDotDotToken) return undefined;
    return { name: binding.text, type: checker.typeToString(checker.getTypeAtLocation(parameter)) };
  });
  if (![result, ...parameters.map((parameter) => parameter?.type)].every((type) => type && type in CONVERSIONS))
    return undefined;
  if (result !== "boolean" && !isUsed(checker, fn, sources)) return undefined;
  const taken = parameters.map((parameter) => `${parameter!.name}: ${parameter!.type}`).join(", ");
  const passed = parameters.map((parameter) => `${CONVERSIONS[parameter!.type]}${parameter!.name}`).join(", ");
  const host = `${fn.name.text}$host`;
  const call = `${CONVERSIONS[result]}${fn.name.text}(${passed});`;
  return `function ${host}(${taken}): ${result} { ${result === "void" ? "" : "return "}${call} } export { ${host} as ${name} };`;
}

/** The program uses `fn` somewhere, its own exports aside: a call may pass a value of another type. */
function isUsed(checker: ts.TypeChecker, fn: ts.FunctionDeclaration, sources: readonly ts.SourceFile[]): boolean {
  const mayBeFn = (name: ts.Identifier): boolean => {
    const symbol = checker.getSymbolAtLocation(name);
    const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return !target?.valueDeclaration || target.valueDeclaration === fn;
  };
  const uses = (node: ts.Node): boolean =>
    !ts.isExportSpecifier(node) &&
    ((ts.isIdentifier(node) && node !== fn.name && node.text === fn.name!.text && mayBeFn(node)) ||
      forEachChild(node, uses) === true);
  return sources.some(uses);
}
