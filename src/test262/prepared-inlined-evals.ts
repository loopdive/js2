// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { sourceFailsCompileGates } from "../compiler.js";
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { type InlineEvalFacts, inlinedEvalEdits } from "../ir/eval/inline-eval-text.js";
import { literalFunctionTexts } from "../ir/eval/literal-dynamic-code.js";
import { mayWriteGlobalKey, pristineBuiltinGlobal } from "../ir/realm/builtin-global-binding.js";
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceMayWriteUnspelledMember,
} from "../shared/intrinsic-prototype-writes.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import { applyEdits, markWrittenOver, type WrittenOver } from "../shared/written-over-source.js";
import { ts } from "../ts-api.js";
import type { Test262CompileOptions } from "./test262-prepared-entry.js";

interface Graph {
  readonly files: Record<string, string>;
  readonly ast: MultiTypedAST;
  /** What each file written over was, for a later analysis of `files` to mark again. */
  readonly writtenOver: ReadonlyMap<string, WrittenOver>;
}

/** What an analysis says that the rewrite of its evals needs. */
const factsOf = ({ checker, sourceFiles }: MultiTypedAST): Omit<InlineEvalFacts, "mayReplaceEval"> => ({
  isBuiltinEval: pristineBuiltinGlobal(checker, sourceFiles),
  observesGlobalObject: holdsGlobalObject(sourceFiles, sourceFiles.flatMap(literalFunctionTexts)),
});

type FunctionTexts = ReturnType<typeof literalFunctionTexts>;

/** Whether code of the sources, or of a literal `Function` text in them (`Function("return this")()`), holds the global object. */
const holdsGlobalObject = (sources: readonly ts.SourceFile[], functions: FunctionTexts): boolean =>
  [...sources, ...functions.map(({ source }) => source)].some(sourceMayWriteGlobalObject);

/** Whether the code of the program, the written texts included, may replace the global `eval`. */
function mayReplaceEval({ checker, sourceFiles }: MultiTypedAST): boolean {
  const functions = sourceFiles.flatMap(literalFunctionTexts);
  if (!holdsGlobalObject(sourceFiles, functions)) return false;
  const seen = new Set<ts.Node>(functions.map(({ callee }) => callee));
  return (
    mayWriteGlobalKey(checker, sourceFiles, "eval", seen) ||
    functions.some(({ source }) => sourceMayWriteUnspelledMember(source) || sourceMayWriteBindingUnseen(source, "eval"))
  );
}

/** The graph with the edits that `facts` allow, analyzed again; undefined where there are none. */
function written(
  { files, ast }: Pick<Graph, "files" | "ast">,
  facts: InlineEvalFacts,
  analyze: (files: Record<string, string>) => MultiTypedAST,
): Graph | undefined {
  const inlined = { ...files };
  const writtenOver = new Map<string, WrittenOver>();
  for (const source of ast.sourceFiles) {
    const name = Object.keys(files).find(
      (key) => normalizeMultiFileName(key) === normalizeMultiFileName(source.fileName),
    );
    const edits = name ? inlinedEvalEdits(source, facts) : [];
    if (edits.length === 0) continue;
    inlined[name!] = applyEdits(source.text, edits);
    writtenOver.set(source.fileName, { source: source.text, edits });
  }
  if (writtenOver.size === 0) return undefined;
  const result = analyze(inlined);
  markWrittenOver(result.sourceFiles, writtenOver);
  return { files: inlined, ast: result, writtenOver };
}

/**
 * The graph with its literal eval texts written into their callers (`inline-eval-text.ts`), analyzed again. The texts
 * join the program there, so the result says whether code may replace the global `eval`; then each call asks for it
 * where it runs, if the program is one script. A result that fails the gates of a compile has none written.
 */
export function withInlinedEvals(
  files: Record<string, string>,
  ast: MultiTypedAST,
  analyze: (files: Record<string, string>) => MultiTypedAST,
  options: Test262CompileOptions,
): Graph {
  const passing = (graph: Graph | undefined): Graph | undefined =>
    graph?.ast.sourceFiles.some((source) => sourceFailsCompileGates(source, graph.ast, options)) ? undefined : graph;
  const facts = factsOf(ast);
  const asBefore: Graph = { files, ast, writtenOver: new Map() };
  const plain = passing(written(asBefore, { ...facts, mayReplaceEval: false }, analyze));
  if (!plain) return asBefore;
  if (!mayReplaceEval(plain.ast)) return plain;
  if (ownSources(ast.sourceFiles).length !== 1) return asBefore;
  return passing(written(asBefore, { ...facts, mayReplaceEval: true }, analyze)) ?? asBefore;
}
