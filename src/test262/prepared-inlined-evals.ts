// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { sourceFailsCompileGates } from "../compiler.js";
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { inlinedEvalEdits } from "../ir/eval/inline-eval-text.js";
import { literalDynamicCodeTexts } from "../ir/eval/literal-dynamic-code.js";
import { mayWriteGlobalKey, pristineBuiltinGlobal } from "../ir/realm/builtin-global-binding.js";
import { sourceMayWriteGlobalObject } from "../shared/intrinsic-prototype-writes.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import { applyEdits, markWrittenOver, type WrittenOver } from "../shared/written-over-source.js";
import { isModuleSourceFile } from "../shared/is-strict-function.js";
import { ts } from "../ts-api.js";
import type { Test262CompileOptions } from "./test262-prepared-entry.js";

interface Graph {
  readonly files: Record<string, string>;
  readonly ast: MultiTypedAST;
  /** What each file written over was, for a later analysis of `files` to mark again. */
  readonly writtenOver: ReadonlyMap<string, WrittenOver>;
}

/** Whether code of `source`, or of a literal `Function` text in it (`Function("return this")()`), holds the global object. */
const holdsGlobalObject = (source: ts.SourceFile): boolean =>
  sourceMayWriteGlobalObject(source) ||
  literalDynamicCodeTexts(source.fileName, source.text, true).some(
    ({ kind, name, text }) =>
      kind === "function" &&
      sourceMayWriteGlobalObject(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)),
  );

/** `$262.evalScript(…)`: the harness gives a test this object, whose method has the host run a Script. */
const runsScript = ({ expression }: ts.CallExpression): boolean =>
  ts.isPropertyAccessExpression(expression) &&
  expression.name.text === "evalScript" &&
  ts.isIdentifier(expression.expression) &&
  expression.expression.text === "$262";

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
  const isBuiltin = pristineBuiltinGlobal(ast.checker, ast.sourceFiles);
  const isOnlyScript = ownSources(ast.sourceFiles).length === 1 && !ast.sourceFiles.some(isModuleSourceFile);
  const observesGlobalObject = ast.sourceFiles.some(holdsGlobalObject);
  const facts = { isBuiltin, observesGlobalObject, isOnlyScript, runsScript };
  const asBefore: Graph = { files, ast, writtenOver: new Map() };
  const write = (mayReplaceEval: boolean): Graph => {
    const inlined = { ...files };
    const writtenOver = new Map<string, WrittenOver>();
    for (const source of ast.sourceFiles) {
      const name = Object.keys(files).find(
        (key) => normalizeMultiFileName(key) === normalizeMultiFileName(source.fileName),
      );
      const edits = name ? inlinedEvalEdits(source, { ...facts, mayReplaceEval }) : [];
      if (edits.length === 0) continue;
      inlined[name!] = applyEdits(source.text, edits);
      writtenOver.set(source.fileName, { source: source.text, edits });
    }
    if (writtenOver.size === 0) return asBefore;
    const result = analyze(inlined);
    markWrittenOver(result.sourceFiles, writtenOver);
    return { files: inlined, ast: result, writtenOver };
  };
  const passesGates = ({ ast: result }: Graph) =>
    !result.sourceFiles.some((source) => sourceFailsCompileGates(source, result, options));
  const mayReplaceEval = ({ ast: { checker, sourceFiles } }: Graph) =>
    sourceFiles.some(holdsGlobalObject) && mayWriteGlobalKey(checker, sourceFiles, "eval", new Set());
  const plain = write(false);
  if (plain === asBefore || !passesGates(plain)) return asBefore;
  if (!mayReplaceEval(plain)) return plain;
  const guarded = isOnlyScript ? write(true) : asBefore;
  return passesGates(guarded) ? guarded : asBefore;
}
