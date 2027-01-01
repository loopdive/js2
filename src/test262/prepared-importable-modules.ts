// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) The modules a strict Prepared compile gets beside its program for its `import()` calls
 * (`Test262CompileOptions.importableModules`). A static import of a module that cannot be linked is an error of the
 * program; an `import()` of it rejects with that SyntaxError when it runs, and nothing the module requests runs either.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import type { CompileOptions } from "../index.js";
import { ts } from "../ts-api.js";
import { isImportExpression } from "../shared/import-calls.js";
import { attributesOnTheirLine } from "./import-attributes-line-break.js";
import { moduleLinking } from "./prepared-module-linking.js";
import { withoutSourceImports } from "./source-phase-imports.js";

type Files = Record<string, string>;

/** What stands for a module that cannot be linked, by why: it, or one it requests, does not parse or link, or is absent. */
const UNLINKABLE = `throw new SyntaxError("The module cannot be linked");`;
const ABSENT = `throw new TypeError("Cannot find module");`;

/** The names of the `importable` modules as the analysis spells them. */
export const importableNames = (importable: Files | undefined): ReadonlySet<string> =>
  new Set(Object.keys(importable ?? {}).map(normalizeMultiFileName));

/** Blanking an unused declaration may erase the last import() in the
 * graph. Its target still belongs to the lazy graph, even if the remaining
 * program never evaluates it. Only inspect changed sources and use their
 * original bound specifiers, before the next analysis loses those edges. */
export function retainElidedImports(before: MultiTypedAST, files: Files, names: Set<string>) {
  if (before.sourceFiles.length < 2) return;
  const sources = new Map(before.sourceFiles.map((source) => [source.fileName, source]));
  for (const [file, text] of Object.entries(files)) {
    const source = sources.get(normalizeMultiFileName(file));
    if (!source || source.text === text || !/\bimport\s*[(\/]/.test(source.text)) continue;
    function visit(node: ts.Node): void {
      if (isImportExpression(node) && text[node.getStart()] === " ") {
        const id = node.arguments[0];
        const target =
          id &&
          ts.isStringLiteralLike(id) &&
          before.checker.getSymbolAtLocation(id)?.declarations?.find(ts.isSourceFile);
        if (target && target !== before.entryFile) names.add(normalizeMultiFileName(target.fileName));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}

interface AnalyzedFiles {
  readonly files: Files;
  readonly ast: MultiTypedAST;
}

/**
 * `files` and their analysis, with every source phase import as one the parser knows and every import attribute where it
 * looks for it, and each module of `names` that cannot be linked replaced by one that throws.
 */
export function linkedGraph(
  files: Files,
  names: ReadonlySet<string>,
  analyze: (files: Files) => MultiTypedAST,
  options: CompileOptions,
): AnalyzedFiles {
  const withTexts = (graph: AnalyzedFiles, texts: ReadonlyMap<string, string>): AnalyzedFiles => {
    if (texts.size === 0) return graph;
    const replaced = Object.fromEntries(
      Object.entries(graph.files).map(([name, text]) => [name, texts.get(normalizeMultiFileName(name)) ?? text]),
    );
    return { files: replaced, ast: analyze(replaced) };
  };
  const supplied = { files, ast: analyze(files) };
  const phased = withTexts(supplied, withoutSourceImports(supplied.ast.sourceFiles));
  const parsed = withTexts(phased, attributesOnTheirLine(phased.ast.sourceFiles));
  return names.size === 0 ? parsed : withTexts(parsed, unlinkableModules(parsed.ast, names, options));
}

/**
 * What stands for each module of `names` that cannot be linked, itself or for one it requests, directly or not. The whole
 * graph loads before any of it links (§16.2.1.6.1.1), so a module that is absent or does not parse comes first.
 */
function unlinkableModules(
  ast: MultiTypedAST,
  names: ReadonlySet<string>,
  options: CompileOptions,
): ReadonlyMap<string, string> {
  const linking = moduleLinking(ast, options);
  const standIns = new Map<ts.SourceFile, string>();
  const standIn = (module: ts.SourceFile, fails: (module: ts.SourceFile) => boolean): string | undefined => {
    if (fails(module)) return UNLINKABLE;
    for (const [, requested] of linking.requestsOf(module)) {
      const text = requested ? standIns.get(requested) : ABSENT;
      if (text) return text;
    }
    return undefined;
  };
  const modules = ast.sourceFiles.filter(({ fileName }) => names.has(normalizeMultiFileName(fileName)));
  for (const fails of [linking.failsToParse, (module: ts.SourceFile) => linking.unlinkedPlace(module) !== undefined])
    for (let size = -1; size !== standIns.size; ) {
      size = standIns.size;
      for (const module of modules) {
        const text = standIns.has(module) ? undefined : standIn(module, fails);
        if (text) standIns.set(module, text);
      }
    }
  return new Map([...standIns].map(([{ fileName }, text]) => [normalizeMultiFileName(fileName), text]));
}
