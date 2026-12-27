// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9018, #9270) The functions a host calls. Their types are hints like any other, so a function is compiled as its
 * JavaScript. But a host can pass only numbers to a Wasm function: `f(x: number): boolean` takes an f64 and answers an
 * i32. So a function of numbers and Booleans gets an entry with those types, which the module exports in its place:
 * `function host$0(host$p0: number): boolean { return !!f(+host$p0); } export { host$0 as f };`.
 */
import { exportedValues } from "../shared/aliased-symbol.js";
import { namesValue } from "../shared/module-requests.js";
import { ts } from "../ts-api.js";
import { adoptNode, parsedStatement, replaceNodes } from "./js-variable-split.js";
import type { SourceEdits } from "./source-edits.js";
import { writtenTypes } from "./written-types.js";

/** An entry for the host. */
export interface HostEntry {
  readonly text: string;
  /** Where the entry module exports the function. */
  readonly at: ts.Node;
  /** The nodes there that the entry stands in for. */
  readonly replaced: readonly ts.Node[];
  /** The name the function gets, if it has none. */
  readonly named?: string;
}

/** Where the entry module has a function from that it exports. */
interface Origin extends Omit<HostEntry, "text"> {
  /** The name of the function in the entry module. */
  readonly local: string;
  /** The statement that imports it under that name. */
  readonly imported?: string;
}

/** The entries for the functions `entry` exports, also for those it has from another module. */
export function hostEntries(checker: ts.TypeChecker, entry: ts.SourceFile): readonly HostEntry[] {
  // No name in the file begins with this one.
  let prefix = "host$";
  while (entry.text.includes(prefix)) prefix += "$";
  return exportedValues(checker, checker.getSymbolAtLocation(entry)).flatMap(([exported, fn], index) => {
    if (!ts.isFunctionDeclaration(fn) || !namesValue(checker, exported)) return [];
    const types = hostTypes(checker, fn);
    const origin = types && originOf(checker, entry, exported, `${prefix}f${index}`);
    if (!origin) return [];
    const { local, imported = "", ...place } = origin;
    const host = `${prefix}${index}`;
    const exports = `export { ${host} as ${JSON.stringify(exported.name)} };`;
    return { ...place, text: `${imported} ${hostFunction(host, local, types, prefix)} ${exports}` };
  });
}

/** Takes the exports away that the entries replace. */
export function dropReplacedExports(entries: readonly HostEntry[], edits: SourceEdits): void {
  for (const node of new Set(entries.flatMap(({ replaced }) => replaced))) edits.add(node, { kind: "drop" });
}

export function appendHostEntries(file: ts.SourceFile, entries: readonly HostEntry[]): void {
  const added = entries.flatMap(({ at, text, named }, index) => {
    if (named) nameDefaultFunction(file, named);
    const { statements } = parsedStatement(text, false).getSourceFile();
    // The IR knows a function by its place, and one `export *` can export many.
    const start = at.getStart();
    const place = { getStart: () => start, end: start + 1 + index };
    return statements.map((statement) => adoptNode(statement, place, file));
  });
  replaceNodes(file, "statements", [...file.statements, ...added]);
}

function nameDefaultFunction(file: ts.SourceFile, name: string): void {
  const isUnnamed = (node: ts.Statement): boolean => ts.isFunctionDeclaration(node) && !node.name;
  const fn = file.statements.find(isUnnamed) as { name?: ts.Identifier } & ts.FunctionDeclaration;
  const named = parsedStatement(`function ${name}() {}`, false) as ts.FunctionDeclaration;
  fn.name = adoptNode(named.name!, fn, fn);
}

/** `unused` is a name for a function that has none in the entry module. */
function originOf(
  checker: ts.TypeChecker,
  entry: ts.SourceFile,
  exported: ts.Symbol,
  unused: string,
): Origin | undefined {
  const at = exported.declarations?.find((node) => node.getSourceFile() === entry);
  if (!at) {
    const star = starExport(checker, entry, exported);
    return star && { at: star, replaced: [], ...importOf(star, exported.name, unused) };
  }
  if (ts.isFunctionDeclaration(at)) {
    const replaced = [...(at.modifiers ?? [])];
    if (at.name) return { at: at.name, replaced, local: at.name.text };
    return { at: replaced.at(-1)!, replaced, local: unused, named: unused };
  }
  if (ts.isExportAssignment(at) && ts.isIdentifier(at.expression))
    return { at, replaced: [at], local: at.expression.text };
  if (!ts.isExportSpecifier(at)) return undefined;
  const local = (at.propertyName ?? at.name).text;
  const declaration = at.parent.parent;
  return { at, replaced: [at], ...(declaration.moduleSpecifier ? importOf(declaration, local, unused) : { local }) };
}

/** The `export *` that `exported` comes through. */
function starExport(
  checker: ts.TypeChecker,
  entry: ts.SourceFile,
  exported: ts.Symbol,
): ts.ExportDeclaration | undefined {
  return entry.statements.filter(ts.isExportDeclaration).find(({ isTypeOnly, exportClause, moduleSpecifier }) => {
    const module = !isTypeOnly && !exportClause && moduleSpecifier && checker.getSymbolAtLocation(moduleSpecifier);
    return module && checker.getExportsOfModule(module).includes(exported);
  });
}

/** An import of `name` from the module that `from` requests already, so the order of the modules stays. */
function importOf(from: ts.ExportDeclaration, name: string, local: string): Pick<Origin, "local" | "imported"> {
  const module = JSON.stringify((from.moduleSpecifier as ts.StringLiteral).text);
  return { local, imported: `import { ${JSON.stringify(name)} as ${local} } from ${module};` };
}

/** What an entry makes of a value of the type. */
const CONVERSIONS = { number: "+", boolean: "!!", void: "" } as const;
type HostType = keyof typeof CONVERSIONS;

interface HostTypes {
  readonly parameters: readonly HostType[];
  readonly result: HostType;
}

/** The types of the entry for `fn`, or `undefined` where a host cannot pass such values. */
function hostTypes(checker: ts.TypeChecker, fn: ts.FunctionDeclaration): HostTypes | undefined {
  if (!fn.body || fn.asteriskToken) return undefined;
  const read = writtenTypes(checker);
  const written = (annotation: ts.TypeNode): HostType | undefined => {
    const [kind, ...others] = read(annotation) ?? [];
    return others.length === 0 ? hostTypeOf(kind) : undefined;
  };
  const taken = ({ name, type, initializer, questionToken, dotDotDotToken }: ts.ParameterDeclaration) => {
    const isPlain = ts.isIdentifier(name) && name.text !== "this" && !initializer && !questionToken && !dotDotDotToken;
    return isPlain && type ? written(type) : undefined;
  };
  const parameters = fn.parameters.map(taken).filter((type) => type !== undefined);
  if (parameters.length < fn.parameters.length) return undefined;
  const result = fn.type ? written(fn.type) : inferredResult(checker, fn);
  return result && { parameters, result };
}

const hostTypeOf = (name: string | undefined): HostType | undefined =>
  name !== undefined && name in CONVERSIONS ? (name as HostType) : undefined;

function inferredResult(checker: ts.TypeChecker, fn: ts.FunctionDeclaration): HostType | undefined {
  const signature = checker.getSignatureFromDeclaration(fn);
  return signature && hostTypeOf(checker.typeToString(checker.getReturnTypeOfSignature(signature)));
}

/** The function `host` for the function `inner`. No name in the file begins with `prefix`. */
function hostFunction(host: string, inner: string, { parameters, result }: HostTypes, prefix: string): string {
  const taken = parameters.map((type, index) => `${prefix}p${index}: ${type}`).join(", ");
  const passed = parameters.map((type, index) => `${CONVERSIONS[type]}${prefix}p${index}`).join(", ");
  const call = `${result === "void" ? "" : "return "}${CONVERSIONS[result]}${inner}(${passed});`;
  return `function ${host}(${taken}): ${result} { ${call} }`;
}
