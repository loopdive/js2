// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { sourceFailsCompileGates } from "../compiler.js";
import { sourceEarlyErrors } from "../compiler/prepared-pipeline-boundary.js";
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { isStoredInto } from "../shared/binding-writes.js";
import { autoAccessorEdits } from "../ir/classes/auto-accessor-text.js";
import { nameBoundBelow } from "../ir/analysis/ast-scope.js";
import type { InlineEvalFacts } from "../ir/eval/eval-rewrite.js";
import { inlinedEvalEdits } from "../ir/eval/inline-eval-text.js";
import { literalFunctionTexts } from "../ir/eval/literal-dynamic-code.js";
import { mayWriteGlobalKey, pristineBuiltinGlobal, rebindsGlobal } from "../ir/realm/builtin-global-binding.js";
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceMayWriteUnspelledMember,
  sourceWritesMemberNamed,
} from "../shared/intrinsic-prototype-writes.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import {
  applyEdits,
  isBroughtIn,
  markWrittenOver,
  type TextEdit,
  unmaskedText,
  type WrittenOver,
} from "../shared/written-over-source.js";
import { isModuleSourceFile } from "../shared/is-strict-function.js";
import { globalEvalCallee } from "../eval-call-shape.js";
import { ts } from "../ts-api.js";
import type { Test262CompileOptions } from "./test262-prepared-entry.js";

export interface Graph {
  readonly files: Record<string, string>;
  readonly ast: MultiTypedAST;
  /** What each file written over was, for a later analysis of `files` to mark again. */
  readonly writtenOver: ReadonlyMap<string, WrittenOver>;
}

/** `$262.evalScript(…)` of the object that the harness gives a test, whose method has the host run a Script. */
const runsScript = ({ expression }: ts.CallExpression): boolean =>
  ts.isPropertyAccessExpression(expression) &&
  expression.name.text === "evalScript" &&
  ts.isIdentifier(expression.expression) &&
  expression.expression.text === "$262" &&
  !nameBoundBelow(expression, "$262", expression.getSourceFile()) &&
  harnessObject(expression.getSourceFile()) !== undefined;

/** The fallback that the harness's `evalScript` has for an engine without a way to run a Script. */
const isHostsEval = (node: ts.Node): boolean => {
  if (!ts.isCallExpression(node) || !globalEvalCallee(node)?.direct) return false;
  const host = harnessObject(node.getSourceFile());
  return host !== undefined && ts.findAncestor(node, (ancestor) => ancestor === host) !== undefined;
};

/** The harness's own `$262` (`scripts/test262-fyi-runtime.js`): a test may declare or change one itself. */
function harnessObject(file: ts.SourceFile): ts.VariableDeclaration | undefined {
  if (sourceWritesMemberNamed(file, "evalScript")) return undefined;
  const [declared, ...others] = file.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => declarationList.declarations)
    .filter(({ name }) => ts.isIdentifier(name) && name.text === "$262");
  const isHarness = declared?.initializer?.getText().includes("__js2wasm_global_script_eval");
  return others.length === 0 && isHarness ? declared : undefined;
}

/** What an analysis says that the rewrite of its evals needs. */
const factsOf = (
  { checker, sourceFiles }: MultiTypedAST,
  options: Test262CompileOptions,
): Omit<InlineEvalFacts, "mayReplaceEval"> => ({
  isBuiltin: pristineBuiltinGlobal(checker, sourceFiles),
  observesGlobalObject: holdsGlobalObject(sourceFiles, sourceFiles.flatMap(literalFunctionTexts)),
  isOnlyScript: ownSources(sourceFiles).length === 1 && !sourceFiles.some(isModuleSourceFile),
  isValidScript: (text) => {
    const source = ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const asScript = { ...options, scriptGoal: true, inferModuleStrictArguments: false };
    return !sourceEarlyErrors(source, asScript).some(({ severity }) => severity !== "warning");
  },
  runsScript,
  isHostsEval,
});

type FunctionTexts = ReturnType<typeof literalFunctionTexts>;

/** Whether code of the sources, or of a literal `Function` text in them (`Function("return this")()`), holds the global object. */
const holdsGlobalObject = (sources: readonly ts.SourceFile[], functions: FunctionTexts): boolean =>
  [...sources, ...functions.map(({ source }) => source)].some(sourceMayWriteGlobalObject);

/** Whether the code of the program, the written texts included, may replace the global `eval`. */
function mayReplaceEval({ checker, sourceFiles }: MultiTypedAST): boolean {
  if (rebindsGlobal(checker, sourceFiles, "eval")) return true;
  const functions = sourceFiles.flatMap(literalFunctionTexts);
  // A store by the name needs no global object.
  if ([...sourceFiles, ...functions.map(({ source }) => source)].some((source) => isStoredInto(source, "eval")))
    return true;
  if (!holdsGlobalObject(sourceFiles, functions)) return false;
  const seen = new Set<ts.Node>(functions.map(({ callee }) => callee));
  return (
    mayWriteGlobalKey(checker, sourceFiles, "eval", seen) ||
    functions.some(({ source }) => sourceMayWriteUnspelledMember(source) || sourceMayWriteBindingUnseen(source, "eval"))
  );
}

/** What TypeScript says of the form a text gets: a comma without an effect on its left, an arrow function with the global `this`. */
const FORM_DIAGNOSTICS: ReadonlySet<number> = new Set([2695, 7041]);

/** `ast` with its files marked as made by `writtenOver`, and without the diagnostics that only the edits cause. */
export function markedAsWritten(ast: MultiTypedAST, writtenOver: ReadonlyMap<string, WrittenOver>): MultiTypedAST {
  if (writtenOver.size === 0) return ast;
  markWrittenOver(ast.sourceFiles, writtenOver);
  const diagnostics = ast.diagnostics.filter(
    ({ code, file, start, length }) => !(FORM_DIAGNOSTICS.has(code) && file && isBroughtIn(file, start! + length!)),
  );
  return { ...ast, diagnostics };
}

/** The edits of `source`: its auto-accessors and, where `facts` say how, its eval texts, which take what they replace. */
function editsOf(source: ts.SourceFile, facts: InlineEvalFacts | undefined): readonly TextEdit[] {
  const evals = facts ? inlinedEvalEdits(source, facts) : [];
  const isReplaced = (at: number) => evals.some(({ pos, end }) => pos <= at && at < end);
  return [...evals, ...autoAccessorEdits(source).filter(({ pos }) => !isReplaced(pos))];
}

/** The graph with its edits, analyzed again; undefined where there are none. */
function written(
  { files, ast }: Pick<Graph, "files" | "ast">,
  facts: InlineEvalFacts | undefined,
  analyze: (files: Record<string, string>) => MultiTypedAST,
): Graph | undefined {
  const inlined = { ...files };
  const writtenOver = new Map<string, WrittenOver>();
  for (const source of ast.sourceFiles) {
    const name = Object.keys(files).find(
      (key) => normalizeMultiFileName(key) === normalizeMultiFileName(source.fileName),
    );
    const edits = name ? editsOf(source, facts) : [];
    if (edits.length === 0) continue;
    inlined[name!] = applyEdits(source.text, edits);
    writtenOver.set(source.fileName, { source: unmaskedText(source), edits });
  }
  if (writtenOver.size === 0) return undefined;
  return { files: inlined, ast: markedAsWritten(analyze(inlined), writtenOver), writtenOver };
}

/**
 * The graph with its literal eval texts written into their callers (`inline-eval-text.ts`), analyzed again. The texts
 * join the program there, so the result says whether code may replace the global `eval`; then each call asks for it
 * where it runs, if the program is one script. A result that fails the gates of a compile has none written. The
 * auto-accessors are written either way.
 */
export function withInlinedEvals(
  files: Record<string, string>,
  ast: MultiTypedAST,
  analyze: (files: Record<string, string>) => MultiTypedAST,
  options: Test262CompileOptions,
): Graph {
  const passing = (graph: Graph | undefined): Graph | undefined =>
    graph?.ast.sourceFiles.some((source) => sourceFailsCompileGates(source, graph.ast, options)) ? undefined : graph;
  const facts = factsOf(ast, options);
  const asBefore: Graph = { files, ast, writtenOver: new Map() };
  const plain = passing(written(asBefore, { ...facts, mayReplaceEval: false }, analyze));
  const withoutEvals = () => passing(written(asBefore, undefined, analyze)) ?? asBefore;
  if (!mayReplaceEval((plain ?? asBefore).ast)) return plain ?? withoutEvals();
  if (!facts.isOnlyScript) return withoutEvals();
  return passing(written(asBefore, { ...facts, mayReplaceEval: true }, analyze)) ?? withoutEvals();
}
