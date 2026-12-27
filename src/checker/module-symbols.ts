// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10009) What a module exports and an import leads to, from the tables of the binder. */
import { ts } from "../ts-api.js";
import { symbolOf } from "./symbols.js";

type Tables = { readonly exports?: ReadonlyMap<string, ts.Symbol> };

/** `InternalSymbolName.ExportStar`, under which the binder keeps every `export *` of a module. */
const EXPORT_STAR = "__export";
const isInternal = (key: string): boolean => /^__[^_@#]/.test(key);

/** What a name means in its file, or nothing. */
type NameAt = (name: ts.Identifier) => ts.Symbol | undefined;
export type ModuleOf = (specifier: ts.Expression) => ts.SourceFile | undefined;

const tableOf = (symbol: ts.Symbol): ReadonlyMap<string, ts.Symbol> => (symbol as Tables).exports ?? new Map();

export interface ModuleSymbols {
  readonly module: (specifier: ts.Expression) => ts.Symbol | undefined;
  readonly exportsOf: (module: ts.Symbol) => ts.Symbol[];
  /** What the import or re-export `symbol` stands for, itself perhaps another one. */
  readonly target: (symbol: ts.Symbol) => ts.Symbol | undefined;
  /** The end of the chain of imports and re-exports that starts with `symbol`; undefined where it leads to nothing. */
  readonly resolved: (symbol: ts.Symbol) => ts.Symbol | undefined;
  readonly specified: (specifier: ts.ImportSpecifier | ts.ExportSpecifier) => ts.Symbol | undefined;
}

export function moduleSymbols(moduleOf: ModuleOf, nameAt: NameAt): ModuleSymbols {
  const module = (specifier: ts.Expression | undefined): ts.Symbol | undefined => {
    const file = specifier && moduleOf(specifier);
    return file && symbolOf(file);
  };
  const starred = ({ declarations }: ts.Symbol): readonly ts.Symbol[] =>
    (declarations ?? []).flatMap((star) => module((star as ts.ExportDeclaration).moduleSpecifier) ?? []);

  /** The exports by name; of two that `export *` brings, the first. */
  const exportTable = (from: ts.Symbol, seen: Set<ts.Symbol>): ReadonlyMap<string, ts.Symbol> => {
    const own = tableOf(from);
    const stars = own.get(EXPORT_STAR);
    if (!stars) return own;
    seen.add(from);
    const all = new Map(own);
    for (const other of starred(stars)) {
      if (seen.has(other)) continue;
      for (const [key, symbol] of exportTable(other, seen))
        if (key !== "default" && !all.has(key)) all.set(key, symbol);
    }
    return all;
  };
  const exportTables = new Map<ts.Symbol, ReadonlyMap<string, ts.Symbol>>();
  const exportsByName = (from: ts.Symbol): ReadonlyMap<string, ts.Symbol> => {
    let table = exportTables.get(from);
    if (!table) exportTables.set(from, (table = exportTable(from, new Set())));
    return table;
  };
  const member = (specifier: ts.Expression | undefined, name: string): ts.Symbol | undefined => {
    const from = module(specifier);
    return from && exportsByName(from).get(ts.escapeLeadingUnderscores(name) as string);
  };
  const specified = (node: ts.ImportSpecifier | ts.ExportSpecifier): ts.Symbol | undefined => {
    const name = node.propertyName ?? node.name;
    const { moduleSpecifier } = ts.isImportSpecifier(node) ? node.parent.parent.parent : node.parent.parent;
    if (moduleSpecifier) return member(moduleSpecifier as ts.Expression, name.text);
    return ts.isIdentifier(name) ? nameAt(name) : undefined;
  };
  /** What stands on the right of `import a = N.b` or `import a = require("b")`. */
  const referenced = (node: ts.ModuleReference): ts.Symbol | undefined => {
    if (ts.isExternalModuleReference(node)) return module(node.expression);
    if (ts.isIdentifier(node)) return nameAt(node);
    const holder = referenced(node.left);
    const namespace = holder && resolved(holder);
    return namespace && exportsByName(namespace).get(node.right.escapedText as string);
  };
  const target = ({ declarations }: ts.Symbol): ts.Symbol | undefined => {
    for (const node of declarations ?? []) {
      if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) return specified(node);
      if (ts.isImportClause(node)) return member(node.parent.moduleSpecifier, "default");
      if (ts.isNamespaceImport(node)) return module(node.parent.parent.moduleSpecifier);
      if (ts.isNamespaceExport(node)) return module(node.parent.moduleSpecifier);
      if (ts.isImportEqualsDeclaration(node)) return referenced(node.moduleReference);
      if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) return nameAt(node.expression);
    }
    return undefined;
  };
  const resolved = (symbol: ts.Symbol): ts.Symbol | undefined => {
    const passed = new Set<ts.Symbol>();
    let at: ts.Symbol | undefined = symbol;
    while (at && at.flags & ts.SymbolFlags.Alias) {
      if (passed.has(at)) return undefined;
      passed.add(at);
      at = target(at);
    }
    return at;
  };
  return {
    resolved,
    module,
    exportsOf: (from) => [...exportsByName(from)].flatMap(([key, symbol]) => (isInternal(key) ? [] : [symbol])),
    target,
    specified,
  };
}
