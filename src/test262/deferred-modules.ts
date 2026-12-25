// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9336) `import defer * as ns` and `import.defer()`: a program that defers a module gets one more module, written in
 * JavaScript, that holds the deferred namespace objects and evaluates their modules (`deferred-modules-text.ts`). The
 * statement becomes an import of that object, so the program no longer requests the deferred module and startup leaves
 * it out; `import.defer()` answers the same object (`ir/modules/dynamic-imports.ts`).
 */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { createModuleExports, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { relativeSpecifier } from "../ir/modules/dynamic-imports.js";
import { deferredModulesFile, deferredNamespaceName } from "../shared/contracts/deferred-modules.js";
import { importPhase, isImportExpression } from "../shared/import-calls.js";
import { moduleRequests } from "../shared/module-requests.js";
import { ts } from "../ts-api.js";
import { deferredModulesText, type GraphModule, STARTUP_MODULE_ENDS, type StartupPlace } from "./deferred-modules-text.js";

type Files = Record<string, string>;

interface DeferredImport {
  readonly statement: ts.ImportDeclaration;
  readonly binding: ts.Identifier;
  readonly module: ts.SourceFile;
}

/** `files` with their deferred imports expressed through that module; `files` itself where they have none. */
export function withDeferredModules(files: Files, ast: MultiTypedAST): Files {
  if (!ast.sourceFiles.some(({ text }) => /\bdefer\b/.test(text))) return files;
  const moduleExports = createModuleExports(ast.checker, ast.sourceFiles);
  const imports = ast.sourceFiles.flatMap((source) => deferredImports(source, moduleExports));
  const deferred = new Set([...imports.map(({ module }) => module), ...calledModules(ast, moduleExports)]);
  if (deferred.size === 0) return files;

  const requests = moduleRequests(ast.checker);
  const requested = (source: ts.SourceFile): readonly ts.SourceFile[] =>
    source.statements.flatMap((statement) => {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
      if (isDeferredImport(statement) || !requests(statement)) return [];
      return moduleExports.moduleOf(statement.moduleSpecifier) ?? [];
    });
  const file = deferredModulesFile(ast.entryFile.fileName);
  const graph = reachedFrom(deferred, requested);
  const startup = ts.isExternalModule(ast.entryFile) ? startupPlaces(ast.entryFile, requested) : new Map<ts.SourceFile, StartupPlace>();
  const counts = graph.some((module) => startup.has(module));
  const text = deferredModulesText(
    graph.map(
      (module): GraphModule => ({
        specifier: relativeSpecifier(file, module.fileName),
        requests: requested(module).map((request) => graph.indexOf(request)),
        startup: startup.get(module),
      }),
    ),
    [...deferred].map((module) => moduleExports.exportedNames(module)),
  );

  const sources = new Map(ast.sourceFiles.map((source) => [normalizeMultiFileName(source.fileName), source]));
  const indices = new Map([...deferred].map((module, index) => [module, index]));
  const rewritten = Object.entries(files).map(([name, original]) => {
    const source = sources.get(normalizeMultiFileName(name))!;
    const from = JSON.stringify(relativeSpecifier(source.fileName, file));
    const own = imports.filter(({ statement }) => statement.getSourceFile() === source);
    const edits = own.map(({ statement, binding, module }) => ({
      start: statement.getStart(source),
      end: statement.end,
      text: `import { ${deferredNamespaceName(indices.get(module)!)} as ${binding.text} } from ${from};`,
    }));
    const ends = counts && startup.has(source) ? endOfModule(from) : "";
    return [name, replaced(original, edits) + ends];
  });
  return { ...Object.fromEntries(rewritten), [file]: text };
}

const isDeferredImport = (statement: ts.Statement): statement is ts.ImportDeclaration =>
  ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier === ts.SyntaxKind.DeferKeyword;

function deferredImports(source: ts.SourceFile, { moduleOf }: ModuleExports): readonly DeferredImport[] {
  return source.statements.filter(isDeferredImport).flatMap((statement) => {
    const module = moduleOf(statement.moduleSpecifier);
    const bindings = statement.importClause!.namedBindings;
    return module && bindings && ts.isNamespaceImport(bindings) ? [{ statement, binding: bindings.name, module }] : [];
  });
}

/** The modules an `import.defer()` may name: a computed specifier may be any module's. */
function calledModules({ sourceFiles }: MultiTypedAST, { moduleOf }: ModuleExports): readonly ts.SourceFile[] {
  const modules = sourceFiles.filter(ts.isExternalModule);
  const called = new Set<ts.SourceFile>();
  // TypeScript resolves no specifier in a `with` body.
  const spelled = (specifier: ts.StringLiteralLike): ts.SourceFile | undefined =>
    modules.find(({ fileName }) => relativeSpecifier(specifier.getSourceFile().fileName, fileName) === specifier.text);
  const visit = (node: ts.Node): void => {
    if (isImportExpression(node) && importPhase(node) === "defer") {
      const [specifier] = node.arguments;
      const literal = specifier && ts.isStringLiteralLike(specifier);
      const named = literal ? [moduleOf(specifier) ?? spelled(specifier)] : modules;
      for (const module of named) if (module) called.add(module);
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return [...called];
}

type Requested = (source: ts.SourceFile) => readonly ts.SourceFile[];

/** `modules` and what they request, directly or not. */
function reachedFrom(modules: Iterable<ts.SourceFile>, requested: Requested): readonly ts.SourceFile[] {
  const reached = new Set(modules);
  for (const module of reached) for (const request of requested(module)) reached.add(request);
  return [...reached];
}

/**
 * When startup evaluates each module it runs, in modules ended before (§16.2.1.6.1.3.1 InnerModuleEvaluation): a module
 * on an import cycle is evaluating until the cycle's last one ends.
 */
function startupPlaces(entry: ts.SourceFile, requested: Requested): ReadonlyMap<ts.SourceFile, StartupPlace> {
  const begins = new Map<ts.SourceFile, number>();
  const order: ts.SourceFile[] = [];
  const evaluate = (module: ts.SourceFile): void => {
    if (begins.has(module)) return;
    begins.set(module, order.length);
    requested(module).forEach(evaluate);
    order.push(module);
  };
  evaluate(entry);
  const reached = new Map(order.map((module) => [module, new Set(reachedFrom([module], requested))]));
  const onCycle = (one: ts.SourceFile, other: ts.SourceFile): boolean =>
    reached.get(one)!.has(other) && reached.get(other)!.has(one);
  const ends = (module: ts.SourceFile): number => Math.max(...order.map((other, place) => (onCycle(module, other) ? place : -1)));
  return new Map(order.map((module) => [module, { begins: begins.get(module)!, ends: ends(module) }]));
}

/** What a module startup runs ends with, so that the count goes up. */
const endOfModule = (from: string): string =>
  `\n;import { ${STARTUP_MODULE_ENDS} as ${END_BINDING} } from ${from}; ${END_BINDING}();`;

/** A name no program is likely to hold; one that does is refused as a duplicate. */
const END_BINDING = "$js2$startupModuleEnds";

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** `text` with the `edits`, which come in source order. Each keeps the lines after it where they are. */
function replaced(text: string, edits: readonly Edit[]): string {
  const parts: string[] = [];
  let from = 0;
  for (const edit of edits) {
    const lines = text.slice(edit.start, edit.end).replace(/[^\n]/g, "");
    parts.push(text.slice(from, edit.start), edit.text, lines);
    from = edit.end;
  }
  return parts.join("") + text.slice(from);
}
