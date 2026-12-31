// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9336) `import defer * as ns` and `import.defer()`: a program that defers a module gets one more module, written in
 * JavaScript, that holds the deferred namespace objects (`deferred-modules-text.ts`). The statement becomes an import of
 * that object, so the program no longer requests the deferred module and startup leaves it out; `import.defer()` answers the
 * same object (`ir/modules/dynamic-imports.ts`).
 */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { importCalls, inPhase, namedModules } from "../ir/modules/dynamic-imports.js";
import { createModuleExports, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { deferredModulesFile, deferredNamespaceName } from "../shared/contracts/deferred-modules.js";
import { relativeSpecifier } from "../shared/contracts/relative-specifier.js";
import { ts } from "../ts-api.js";
import { deferredModulesText } from "./deferred-modules-text.js";

type Files = Record<string, string>;

interface DeferredImport {
  readonly statement: ts.ImportDeclaration;
  readonly binding: ts.Identifier;
  readonly module: ts.SourceFile;
}

/** `files` with their deferred imports expressed through that module; `files` itself where they have none. */
export function withDeferredModules(files: Files, ast: MultiTypedAST): Files {
  if (!ast.sourceFiles.some(({ text }) => /\bdefer\b/.test(text))) return files;
  const moduleExports = createModuleExports(ast.names, ast.sourceFiles);
  const imports = ast.sourceFiles.flatMap((source) => deferredImports(source, moduleExports));
  const deferred = [...new Set([...imports.map(({ module }) => module), ...calledModules(ast, moduleExports)])];
  if (deferred.length === 0) return files;

  const file = deferredModulesFile(ast.entryFile.fileName);
  const text = deferredModulesText(
    deferred.map((module) => ({
      specifier: relativeSpecifier(file, module.fileName),
      names: moduleExports.exportedNames(module),
    })),
  );
  return { ...withNamespaceImports(files, ast, file, { imports, deferred }), [file]: text };
}

/**
 * `files`, whose deferred `imports` name the objects of the added `file`. An entry that is a module evaluates `file` before
 * all others.
 */
function withNamespaceImports(
  files: Files,
  { sourceFiles, entryFile }: MultiTypedAST,
  file: string,
  {
    imports,
    deferred,
  }: {
    readonly imports: readonly DeferredImport[];
    readonly deferred: readonly ts.SourceFile[];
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
    const start = source.statements[0]?.getStart(source) ?? 0;
    const evaluator = { start, end: start, text: `import ${from}; ` };
    const starts = source === entryFile && ts.isExternalModule(source);
    return [name, replaced(original, starts ? [evaluator, ...edits] : edits)];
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
function calledModules(ast: MultiTypedAST, { moduleOf }: ModuleExports): readonly ts.SourceFile[] {
  const modules = ast.sourceFiles.filter(ts.isExternalModule);
  return ast.sourceFiles.flatMap((source) => {
    const calls = inPhase(importCalls(source), "defer");
    // Most programs with the word have no such call, and need no types here.
    return calls.length === 0 ? [] : [...namedModules(ast.checker, source, calls, modules, moduleOf).keys()];
  });
}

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
