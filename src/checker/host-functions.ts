// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9018, #9270) The functions a host calls. Their types are hints like any other, so a function is compiled as its
 * JavaScript. But a host can pass only numbers to a Wasm function: `f(x: number): boolean` takes an f64 and answers an
 * i32. So a function of numbers and Booleans gets an entry with those types, which the module exports in its place:
 * `function f$host(p$0: number): boolean { return !!f(+p$0); }`.
 */
import { ts } from "../ts-api.js";
import { adoptNode, parsedStatement, replaceNodes } from "./js-variable-split.js";
import type { SourceEdits } from "./source-edits.js";

/** An entry for the host. */
export interface HostEntry {
  /** The nodes of the entry module that export the function until now. */
  readonly replaced: readonly ts.Node[];
  readonly text: string;
  /** Where the entry module exports the function. */
  readonly at: ts.Node;
}

/** Where the entry module has a function from that it exports. */
interface Origin {
  readonly at: ts.Node;
  readonly replaced: readonly ts.Node[];
  /** The name of the function in the entry module. */
  readonly local: string;
  /** The statement that gives it that name, if there is none. */
  readonly declared?: string;
}

/** The name an exported function without one gets. */
const UNNAMED = "default$inner";

/** The entries for the functions `entry` exports, also for those it has from another module. */
export function hostEntries(checker: ts.TypeChecker, entry: ts.SourceFile): readonly HostEntry[] {
  const module = checker.getSymbolAtLocation(entry);
  return (module ? checker.getExportsOfModule(module) : []).flatMap((exported) => {
    const isAlias = (exported.flags & ts.SymbolFlags.Alias) !== 0;
    const fn = (isAlias ? checker.getAliasedSymbol(exported) : exported).valueDeclaration;
    const types = fn && ts.isFunctionDeclaration(fn) ? hostTypes(checker, fn) : undefined;
    const origin = types && originOf(checker, entry, exported);
    if (!origin) return [];
    const { at, replaced, local, declared = "" } = origin;
    return { at, replaced, text: `${declared} ${entryText(exported.name, local, types)}` };
  });
}

/** Takes the exports away that the entries replace. */
export function dropReplacedExports(entries: readonly HostEntry[], edits: SourceEdits): void {
  for (const node of new Set(entries.flatMap(({ replaced }) => replaced))) edits.add(node, { kind: "drop" });
}

export function appendHostEntries(file: ts.SourceFile, entries: readonly HostEntry[]): void {
  const unnamed = file.statements.find((statement) => ts.isFunctionDeclaration(statement) && !statement.name);
  if (unnamed) {
    const { name } = parsedStatement(`function ${UNNAMED}() {}`, false) as ts.FunctionDeclaration;
    (unnamed as { name?: ts.Identifier }).name = adoptNode(name!, unnamed, unnamed);
  }
  const added = entries.flatMap(({ at, text }, index) => {
    const { statements } = parsedStatement(text, false).getSourceFile();
    // The IR knows a function by its place, and one `export *` can export many.
    const start = at.getStart();
    const place = { getStart: () => start, end: start + 1 + index };
    return statements.map((statement) => adoptNode(statement, place, file));
  });
  replaceNodes(file, "statements", [...file.statements, ...added]);
}

function originOf(checker: ts.TypeChecker, entry: ts.SourceFile, exported: ts.Symbol): Origin | undefined {
  const at = exported.declarations?.find((node) => node.getSourceFile() === entry);
  if (!at) return importedFrom(starExport(checker, entry, exported), exported.name, exported.name);
  if (ts.isFunctionDeclaration(at))
    return { at: at.name ?? at.modifiers!.at(-1)!, replaced: at.modifiers!, local: at.name?.text ?? UNNAMED };
  if (ts.isExportAssignment(at) && ts.isIdentifier(at.expression))
    return { at, replaced: [at], local: at.expression.text };
  if (!ts.isExportSpecifier(at)) return undefined;
  const local = (at.propertyName ?? at.name).text;
  const declaration = at.parent.parent;
  if (!declaration.moduleSpecifier) return { at, replaced: [at], local };
  return { ...importedFrom(declaration, local, exported.name), at, replaced: [at] };
}

/** The `export *` that `exported` comes through. */
function starExport(checker: ts.TypeChecker, entry: ts.SourceFile, exported: ts.Symbol): ts.ExportDeclaration {
  return entry.statements.filter(ts.isExportDeclaration).find(({ exportClause, moduleSpecifier }) => {
    const module = !exportClause && moduleSpecifier && checker.getSymbolAtLocation(moduleSpecifier);
    return module && checker.getExportsOfModule(module).includes(exported);
  })!;
}

/** An import of `name` from the module that `at` requests already, so the order of the modules stays. */
function importedFrom(at: ts.ExportDeclaration, name: string, exportedAs: string): Origin {
  const local = `${exportedAs}$inner`;
  const module = JSON.stringify((at.moduleSpecifier as ts.StringLiteral).text);
  return { at, replaced: [], local, declared: `import { ${name} as ${local} } from ${module};` };
}

/** What an entry makes of a value of the type, by its text. */
const CONVERSIONS: Readonly<Record<string, string>> = { number: "+", boolean: "!!", void: "" };

interface HostTypes {
  readonly parameters: readonly string[];
  readonly result: string;
}

/** The types of the entry for `fn`, or `undefined` where a host cannot pass such values. */
function hostTypes(checker: ts.TypeChecker, fn: ts.FunctionDeclaration): HostTypes | undefined {
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature || !fn.body || fn.asteriskToken || fn.typeParameters) return undefined;
  const isPlain = ({ name, type, initializer, questionToken, dotDotDotToken }: ts.ParameterDeclaration): boolean =>
    ts.isIdentifier(name) && name.text !== "this" && !!type && !initializer && !questionToken && !dotDotDotToken;
  if (!fn.parameters.every(isPlain)) return undefined;
  const parameters = fn.parameters.map((parameter) => checker.typeToString(checker.getTypeAtLocation(parameter)));
  const result = checker.typeToString(checker.getReturnTypeOfSignature(signature));
  return [result, ...parameters].every((type) => type in CONVERSIONS) ? { parameters, result } : undefined;
}

/** The entry that the module exports as `name`, for the function `inner`. */
function entryText(name: string, inner: string, { parameters, result }: HostTypes): string {
  const taken = parameters.map((type, index) => `p$${index}: ${type}`).join(", ");
  const passed = parameters.map((type, index) => `${CONVERSIONS[type]}p$${index}`).join(", ");
  const call = `${result === "void" ? "" : "return "}${CONVERSIONS[result]}${inner}(${passed});`;
  return `function ${name}$host(${taken}): ${result} { ${call} } export { ${name}$host as ${name} };`;
}
