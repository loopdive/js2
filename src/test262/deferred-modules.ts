// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9336) `import defer * as ns` and `import.defer()`: a program that defers a module gets one more module, written in
 * JavaScript, that holds the deferred namespace objects and evaluates their modules (`deferred-modules-text.ts`). The
 * statement becomes an import of that object, so the program no longer requests the deferred module and startup leaves
 * it out; `import.defer()` answers the same object (`ir/modules/dynamic-imports.ts`).
 */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { importCalls, inPhase, namedModules } from "../ir/modules/dynamic-imports.js";
import { evaluationOrder } from "../ir/modules/module-evaluation-order.js";
import { createModuleExports, importedModule, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { deferredModulesFile, deferredNamespaceName } from "../shared/contracts/deferred-modules.js";
import { moduleRequests } from "../shared/module-requests.js";
import { relativeSpecifier } from "../shared/contracts/relative-specifier.js";
import { ts } from "../ts-api.js";
import {
  deferredModulesText,
  type GraphModule,
  STARTUP_MODULE_ENDS,
  type StartupPlace,
} from "./deferred-modules-text.js";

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
  const deferred = [...new Set([...imports.map(({ module }) => module), ...calledModules(ast, moduleExports)])];
  if (deferred.length === 0) return files;

  const requests = moduleRequests(ast.checker);
  const requested = (source: ts.SourceFile): readonly ts.SourceFile[] =>
    source.statements.flatMap((statement) =>
      isDeferredImport(statement) ? [] : (importedModule(moduleExports.moduleOf, requests, statement) ?? []),
    );
  const file = deferredModulesFile(ast.entryFile.fileName);
  const graph = reachedFrom(deferred, requested);
  const startup = startupPlaces(ast.entryFile, graph, requested);
  const text = deferredModulesText(
    graph.map(
      (module): GraphModule => ({
        specifier: relativeSpecifier(file, module.fileName),
        requests: requested(module).map((request) => graph.indexOf(request)),
        startup: startup.places.get(module),
      }),
    ),
    deferred.map((module) => moduleExports.exportedNames(module)),
  );
  const counted = startup.places.size > 0 ? startup.modules : [];
  return { ...withNamespaceImports(files, ast, file, { imports, deferred, counted }), [file]: text };
}

/** `files`, whose deferred `imports` name the objects of the added `file`, and whose `counted` modules tell it they end. */
function withNamespaceImports(
  files: Files,
  { sourceFiles }: MultiTypedAST,
  file: string,
  {
    imports,
    deferred,
    counted,
  }: {
    readonly imports: readonly DeferredImport[];
    readonly deferred: readonly ts.SourceFile[];
    readonly counted: readonly ts.SourceFile[];
  },
): Files {
  const sources = new Map(sourceFiles.map((source) => [normalizeMultiFileName(source.fileName), source]));
  const rewritten = Object.entries(files).map(([name, original]) => {
    const source = sources.get(normalizeMultiFileName(name))!;
    const from = JSON.stringify(relativeSpecifier(source.fileName, file));
    const own = imports.filter(({ statement }) => statement.getSourceFile() === source);
    const edits = own.map(({ statement, binding, module }) => ({
      start: statement.getStart(source),
      end: statement.end,
      text: `import { ${deferredNamespaceName(deferred.indexOf(module))} as ${binding.text} } from ${from};`,
    }));
    return [name, replaced(original, edits) + (counted.includes(source) ? endOfModule(from) : "")];
  });
  return Object.fromEntries(rewritten);
}

const isDeferredImport = (statement: ts.Statement): statement is ts.ImportDeclaration =>
  ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier === ts.SyntaxKind.DeferKeyword;

/** Those of `source` that are valid: one with a default import too is left as it is, for the early errors to refuse. */
function deferredImports(source: ts.SourceFile, { moduleOf }: ModuleExports): readonly DeferredImport[] {
  return source.statements.filter(isDeferredImport).flatMap((statement) => {
    const module = moduleOf(statement.moduleSpecifier);
    const { name, namedBindings: bindings } = statement.importClause!;
    return module && !name && bindings && ts.isNamespaceImport(bindings) ? [{ statement, binding: bindings.name, module }] : [];
  });
}

/** The modules an `import.defer()` may name. */
function calledModules({ checker, sourceFiles }: MultiTypedAST, { moduleOf }: ModuleExports): readonly ts.SourceFile[] {
  const modules = sourceFiles.filter(ts.isExternalModule);
  return sourceFiles.flatMap((source) => {
    const calls = inPhase(importCalls(source), "defer");
    return [...namedModules(checker, source, calls, modules, moduleOf).keys()];
  });
}

type Requested = (source: ts.SourceFile) => readonly ts.SourceFile[];

/** `modules` and what they request, directly or not. */
function reachedFrom(modules: Iterable<ts.SourceFile>, requested: Requested): readonly ts.SourceFile[] {
  const reached = new Set(modules);
  for (const module of reached) for (const request of requested(module)) reached.add(request);
  return [...reached];
}

/**
 * The `modules` startup runs, and when it evaluates those of `graph` (§16.2.1.6.1.3.1 InnerModuleEvaluation): a module on
 * an import cycle is evaluating until the cycle's last one ends.
 */
function startupPlaces(entry: ts.SourceFile, graph: readonly ts.SourceFile[], requested: Requested) {
  const begins = new Map<ts.SourceFile, number>();
  const roots = ts.isExternalModule(entry) ? [entry] : [];
  const modules = evaluationOrder(roots, requested, (module, ended) => begins.set(module, ended));
  const reaches = (from: ts.SourceFile, to: ts.SourceFile): boolean => reachedFrom([from], requested).includes(to);
  const ends = (module: ts.SourceFile): number =>
    Math.max(
      ...reachedFrom([module], requested)
        .filter((other) => reaches(other, module))
        .map((other) => modules.indexOf(other)),
    );
  const places = new Map<ts.SourceFile, StartupPlace>();
  for (const module of graph) {
    const begin = begins.get(module);
    if (begin !== undefined) places.set(module, { begins: begin, ends: ends(module) });
  }
  return { modules, places };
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
