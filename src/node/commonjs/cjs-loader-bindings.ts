// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Public bindings of a loader. The value carries its original parent through re-exports. */
import { bindsBelow } from "../../ir/analysis/ast-scope.js";
import { ts } from "../../ts-api.js";
import { commonJsValues, importedId } from "./cjs-request-builders.js";
import { directExportNames, hasModifier, importSpecifier } from "../../resolve/module-specifiers.js";

interface Upstream<T> {
  id: string;
  names: ReadonlyMap<string, T>;
  commonJs?: boolean;
}

export function exportedBindings<T>(
  source: ts.SourceFile,
  commonJs: boolean,
  read: (value: ts.Expression) => T | undefined,
  from?: Upstream<T>,
) {
  const names = new Map<string, T>();
  const add = (name: string, value: T | undefined) => {
    if (value !== undefined) names.set(name, value);
  };
  if (commonJs) {
    for (const [key, value] of commonJsValues(source))
      if (ts.isExpression(value)) add(key ?? "module.exports", read(value));
    return names;
  }
  let star = false;
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) add("default", read(statement.expression));
    if (
      ts.isVariableStatement(statement) &&
      hasModifier(statement, ts.SyntaxKind.ExportKeyword) &&
      statement.declarationList.flags & ts.NodeFlags.Const
    )
      for (const { name, initializer } of statement.declarationList.declarations)
        if (ts.isIdentifier(name) && initializer) add(name.text, read(initializer));
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue;
    const foreign = !!statement.moduleSpecifier;
    if (foreign && (!from || importSpecifier(statement) !== from.id)) continue;
    const clause = statement.exportClause;
    if (!clause) star = true;
    else if (ts.isNamedExports(clause))
      for (const item of clause.elements) {
        if (item.isTypeOnly) continue;
        const local = item.propertyName ?? item.name;
        add(item.name.text, foreign ? from?.names.get(local.text) : read(local));
      }
  }
  if (star && from) {
    const hidden = new Set(["default"]);
    for (const statement of source.statements) for (const name of directExportNames(statement)) hidden.add(name);
    for (const [name, value] of from.names) if (!hidden.has(name)) names.set(name, value);
  }
  return names;
}

export function importedBindings<T>(
  source: ts.SourceFile,
  commonJs: boolean,
  { id, names, commonJs: defaultNamespace }: Upstream<T>,
) {
  if (commonJs)
    return (object: ts.Expression, key?: string) =>
      ts.isCallExpression(object) && importedId(object) === id ? names.get(key ?? "module.exports") : undefined;
  const locals = new Map<string, T>();
  const namespaces = new Set<string>();
  const bind = (local: string, external: string) => {
    if (defaultNamespace && external === "default") namespaces.add(local);
    const value = names.get(external);
    if (value !== undefined) locals.set(local, value);
  };
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || importSpecifier(statement) !== id) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) bind(clause.name.text, "default");
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    else if (bindings)
      for (const item of bindings.elements)
        if (!item.isTypeOnly) bind(item.name.text, (item.propertyName ?? item.name).text);
  }
  return (object: ts.Expression, key?: string) => {
    if (!ts.isIdentifier(object) || bindsBelow(object, source)) return;
    if (key === undefined) return locals.get(object.text);
    if (namespaces.has(object.text)) return names.get(key);
  };
}

export type ModuleConsumer = {
  source: ts.SourceFile;
  bindingSource?: ts.SourceFile;
  startsAsCommonJs: boolean;
  loads: readonly { target: string; specifier?: string }[];
};

/** Follow original graph edges, before namespace facades or cycle loaders
 * change the spelling of their targets. Keep each exported name once per origin. */
export class ModuleConsumers {
  private readonly imports = new Map<string, { file: ModuleConsumer; id: string }[]>();
  readonly size: number;
  constructor(readonly files: ReadonlyMap<string, ModuleConsumer>) {
    this.size = files.size;
    for (const file of files.values())
      for (const { specifier, target } of file.loads) {
        if (specifier === undefined) continue;
        const edges = this.imports.get(target) ?? [];
        edges.push({ file, id: specifier });
        this.imports.set(target, edges);
      }
  }

  collect<T>(
    origin: string,
    names: Map<string, T>,
    collect: (
      source: ts.SourceFile,
      commonJs: boolean,
      from: { id: string; names: Map<string, T>; commonJs?: boolean },
    ) => Map<string, T> | undefined,
  ) {
    const seen = new Map<string, Set<string>>();
    const pending = [{ path: origin, names }];
    for (const { path, names } of pending) {
      const known = seen.get(path) ?? new Set<string>();
      const fresh = new Map([...names].filter(([name]) => !known.has(name)));
      if (!fresh.size) continue;
      for (const name of fresh.keys()) known.add(name);
      seen.set(path, known);
      for (const { file, id } of this.imports.get(path) ?? []) {
        const { source, startsAsCommonJs } = file;
        const commonJs = this.files.get(path)?.startsAsCommonJs;
        const direct = !startsAsCommonJs && commonJs && fresh.get("module.exports");
        const visible = direct ? new Map(fresh).set("default", direct) : fresh;
        const next = collect(file.bindingSource ?? source, startsAsCommonJs, { id, names: visible, commonJs });
        if (next?.size) pending.push({ path: source.fileName, names: next });
      }
    }
  }
}
