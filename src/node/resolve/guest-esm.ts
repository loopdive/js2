// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile a registered source once. Its path, module instance and dependency
// namespaces are supplied by the WASI loader at the point of require().
import { GUEST_BUILTINS } from "../library/generated/commonjs.js";
import { CreatedRequire } from "../commonjs/cjs-created-require.js";
import { parseDiagnosticsOf } from "../../checker/misread-syntax.js";
import { applyEdits, freshName, replacement, type TextEdit } from "../commonjs/cjs-module-loader.js";
import { resolvesBelowScript } from "../../ir/analysis/ast-scope.js";
import { guestImportEdits } from "./guest-imports.js";
import { directExportNames, hasModifier, importSpecifier } from "../../resolve/module-specifiers.js";
import { isNonReferenceName } from "../../shared/binding-writes.js";
import { isImportMeta } from "../../shared/new-target-reads.js";
import { isAwaitUsingDeclarationList } from "../../shared/var-declaration-lists.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { commonJsWrapper } from "../commonjs/commonjs-wrapper.js";

function awaits(node: ts.Node): boolean {
  if (isFunctionScopeBoundary(node)) return false;
  return (
    ts.isAwaitExpression(node) ||
    (ts.isForOfStatement(node) && !!node.awaitModifier) ||
    (ts.isVariableDeclarationList(node) && isAwaitUsingDeclarationList(node)) ||
    !!ts.forEachChild(node, (child) => awaits(child) || undefined)
  );
}

// A registered body has no fixed filesystem parent. Link its literal
// builtins now and resolve every import from the copy at run time.
export function templateImports(source: ts.SourceFile, importer: string, builtins: Set<string>, data: Set<string>) {
  return guestImportEdits(
    source,
    importer,
    (id) => {
      if (GUEST_BUILTINS.has(id)) builtins.add(id);
      return false;
    },
    data,
  );
}

export class GuestModuleSyntaxError extends SyntaxError {}

export function guestEsModule(source: ts.SourceFile, builtins: Set<string>, data: Set<string>) {
  const file = source.fileName;
  if (file.endsWith(".cjs")) return;
  const async = awaits(source);
  const syntax = async || ts.isExternalModule(source);
  if (!syntax && !file.endsWith(".mjs")) return;
  const invalid = (what: string): never => {
    throw new GuestModuleSyntaxError(what + " in guest ES module " + file);
  };
  if (parseDiagnosticsOf(source).length) invalid("Invalid syntax");
  for (const { specifier } of CreatedRequire.of(source)?.requires ?? [])
    if (GUEST_BUILTINS.has(specifier)) builtins.add(specifier);
  const job = freshName(source, "__guestJob");
  const publish = freshName(source, "__guestPublish");
  const fallback = freshName(source, "__guestDefault");
  const edits: TextEdit[] = templateImports(source, job + ".importFrom", builtins, data);
  const requests: [string, string[], [string, string][]?][] = [];
  type Import = [number] | [number, string];
  const stars: number[] = [];
  const imports = new Map<string, Import>();
  const exports = new Map<string, string | Import>();
  function read(binding: string | Import) {
    if (typeof binding === "string") return binding;
    const ns = job + ".children[" + binding[0] + "].namespace";
    return binding.length === 1 ? ns : ns + "[" + JSON.stringify(binding[1]) + "]";
  }
  function expose(name: string, binding: string | Import) {
    if (exports.has(name)) invalid("Duplicate export " + name);
    exports.set(name, binding);
  }

  function edge(node: ts.ExportDeclaration | ts.ImportDeclaration) {
    edits.push(replacement(node, ";"));
    const request = importSpecifier(node);
    if (request && GUEST_BUILTINS.has(request)) builtins.add(request);
    if (request && /^data:/i.test(request)) data.add(request);
    const names: string[] = [];
    const value = (name?: string): Import => {
      if (name === undefined) return [requests.length];
      names.push(name);
      return [requests.length, name];
    };
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.name) imports.set(clause.name.text, value("default"));
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) imports.set(bindings.name.text, value());
      else if (bindings)
        for (const spec of bindings.elements) imports.set(spec.name.text, value((spec.propertyName ?? spec.name).text));
    } else {
      const clause = node.exportClause;
      if (!clause) stars.push(requests.length);
      else if (ts.isNamespaceExport(clause)) expose(clause.name.text, value());
      else
        for (const spec of clause.elements) {
          const local = spec.propertyName ?? spec.name;
          if (request === undefined && !ts.isIdentifier(local)) invalid("Invalid export");
          const name = local.text;
          expose(spec.name.text, request === undefined ? name : value(name));
        }
    }
    if (request === undefined) return;
    if (!node.attributes) return void requests.push([request, names]);
    if (node.attributes.token !== ts.SyntaxKind.WithKeyword) invalid("Invalid import attributes");
    const attributes = new Map<string, string>();
    for (const { name, value } of node.attributes.elements) {
      if (!ts.isStringLiteral(value)) return invalid("Invalid import attribute");
      if (attributes.has(name.text)) invalid("Duplicate import attribute " + name.text);
      attributes.set(name.text, value.text);
    }
    requests.push([request, names, [...attributes]]);
  }

  for (const node of source.statements) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) edge(node);
    else if (ts.isExportAssignment(node)) {
      edits.push({ start: node.getStart(), end: node.expression.getStart(), text: "const " + fallback + " = " });
      expose("default", fallback);
    } else if (hasModifier(node, ts.SyntaxKind.ExportKeyword)) {
      const primary = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
      const name = ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) ? node.name?.text : undefined;
      if (primary) expose("default", name ?? fallback);
      else for (const key of directExportNames(node)) expose(key, key);
      if (ts.canHaveModifiers(node))
        for (const mod of ts.getModifiers(node) ?? []) {
          if (mod.kind === ts.SyntaxKind.ExportKeyword || mod.kind === ts.SyntaxKind.DefaultKeyword)
            edits.push(
              replacement(mod, mod.kind === ts.SyntaxKind.DefaultKeyword && !name ? "const " + fallback + " = " : ""),
            );
        }
    }
  }

  function references(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (isImportMeta(node)) edits.push(replacement(node, job + ".meta"));
    else if (
      ts.isIdentifier(node) &&
      imports.has(node.text) &&
      !isNonReferenceName(node) &&
      !resolvesBelowScript(node)
    ) {
      const expression = "(0," + read(imports.get(node.text)!) + ")";
      edits.push(
        replacement(node, ts.isShorthandPropertyAssignment(node.parent) ? node.text + ":" + expression : expression),
      );
    } else ts.forEachChild(node, references);
  }
  const entries = [...exports].map(
    ([key, binding]) => [key, typeof binding === "string" ? (imports.get(binding) ?? binding) : binding] as const,
  );
  const metadata = JSON.stringify({ syntax, async, requests, stars, entries });
  references(source);
  const readers = entries.map(([key, binding]) => "[" + JSON.stringify(key) + "]:()=>" + read(binding));
  const install = publish + "({__proto__:null," + readers.join(",") + "});\n";
  const body = applyEdits(source.text, edits);
  const parameters = job + "," + publish;
  const factory = commonJsWrapper(install + body, parameters);
  if (!factory) throw new Error("Invalid wrapper in guest ES module " + file);
  // A non-awaiting parent can still depend on an async copy. Suspend at
  // publication so its hoisted bindings are visible across a cycle.
  return {
    async,
    emit(canSuspend: boolean) {
      const pause = canSuspend && !async && requests.length > 0;
      const run = async
        ? `async function(${parameters}){${install}if(${job}.wait)await ${job}.wait;\n${body}\n}`
        : pause
          ? `function*(${parameters}){yield ${install}${body}\n}`
          : factory.code;
      return metadata.slice(0, -1) + ",pause:" + pause + ",run:" + run + "}";
    },
  };
}
