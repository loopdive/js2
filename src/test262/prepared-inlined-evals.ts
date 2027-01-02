// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { sourceFailsCompileGates } from "../compiler.js";
import { sourceEarlyErrors } from "../compiler/prepared-pipeline-boundary.js";
import { type MultiTypedAST, withDiagnostics } from "../checker/index.js";
import { checkerOracleOf } from "../checker/oracle.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { isStoredInto } from "../shared/binding-writes.js";
import { autoAccessorEdits } from "../ir/classes/auto-accessor-text.js";
import { classDeclarationEdits } from "../ir/classes/class-declaration-text.js";
import { callerFrameEdits } from "../ir/functions/caller-frame-text.js";
import { nameBoundBelow } from "../ir/analysis/ast-scope.js";
import type { InlineEvalFacts } from "../ir/eval/eval-rewrite.js";
import { inlinedEvalEdits, mayInlineEvalText } from "../ir/eval/inline-eval-text.js";
import { runTimeText } from "../ir/eval/run-time-text.js";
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
import { RUN_TEXTS } from "../shared/contracts/engine-abi.js";
import { globalEvalCallee } from "../eval-call-shape.js";
import { ts } from "../ts-api.js";
import { forModule } from "./prepared-module-linking.js";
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
export const isHostsEval = (node: ts.Node): boolean => {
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

/**
 * What an analysis says that the rewrite of its evals needs. The rewrites ask what names mean, not types: an analysis
 * for proven types would be thrown away with the text (#10690).
 */
const factsOf = (
  { names: checker, sourceFiles }: MultiTypedAST,
  options: Test262CompileOptions,
  isOnlyScript: boolean,
): Omit<InlineEvalFacts, "mayReplaceEval"> => ({
  isBuiltin: pristineBuiltinGlobal(checker, sourceFiles),
  observesGlobalObject: holdsGlobalObject(sourceFiles, sourceFiles.flatMap(literalFunctionTexts)),
  isOnlyScript,
  isValidScript: (text) => {
    const source = ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const asScript = { ...options, scriptGoal: true, inferModuleStrictArguments: false };
    return !sourceEarlyErrors(source, asScript).some(({ severity }) => severity !== "warning");
  },
  runsScript,
  isHostsEval,
  runTimeText: options.realmLibraries?.some(({ library }) => library.globals.includes(RUN_TEXTS))
    ? runTimeText(checker)
    : undefined,
});

type FunctionTexts = ReturnType<typeof literalFunctionTexts>;

/** Whether code of the sources, or of a literal `Function` text in them (`Function("return this")()`), holds the global object. */
const holdsGlobalObject = (sources: readonly ts.SourceFile[], functions: FunctionTexts): boolean =>
  [...sources, ...functions.map(({ source }) => source)].some(sourceMayWriteGlobalObject);

/** Whether the code of the program, the written texts included, may replace the global `eval`. */
function mayReplaceEval({ names: checker, sourceFiles }: MultiTypedAST): boolean {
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

/**
 * What TypeScript says of the form a text gets: a comma without an effect on its left, an arrow function with the
 * global `this`. And of the types in it: the text is JavaScript, which stores any value anywhere.
 */
const FORM_DIAGNOSTICS: ReadonlySet<number> = new Set([2695, 7041, 2322, 2345]);

/** `ast` with its files marked as made by `writtenOver`, and without the diagnostics that only the edits cause. */
export function markedAsWritten(ast: MultiTypedAST, writtenOver: ReadonlyMap<string, WrittenOver>): MultiTypedAST {
  if (writtenOver.size === 0) return ast;
  markWrittenOver(ast.sourceFiles, writtenOver);
  const diagnostics = ast.diagnostics.filter(
    ({ code, file, start, length }) => !(FORM_DIAGNOSTICS.has(code) && file && isBroughtIn(file, start! + length!)),
  );
  return withDiagnostics(ast, { diagnostics });
}

/** The graph with the edits of each source, analyzed again; undefined where there are none. */
function written(
  { files, ast, writtenOver: before }: Graph,
  sourceKeys: ReadonlyMap<string, string>,
  editsOf: (source: ts.SourceFile) => readonly TextEdit[],
  analyze: Analyze,
): Graph | undefined {
  const inlined = { ...files };
  let isEdited = false;
  const writtenOver = new Map(before);
  for (const source of ast.sourceFiles) {
    const name = sourceKeys.get(normalizeMultiFileName(source.fileName));
    if (!name) continue;
    const edits = editsOf(source);
    if (edits.length === 0) continue;
    inlined[name] = applyEdits(source.text, edits);
    writtenOver.set(source.fileName, { source: unmaskedText(source), edits, before: before.get(source.fileName) });
    isEdited = true;
  }
  if (!isEdited) return undefined;
  return { files: inlined, ast: markedAsWritten(analyze(inlined), writtenOver), writtenOver };
}

type Analyze = (files: Record<string, string>) => MultiTypedAST;
/** A written graph, unless it fails the gates of a compile. */
type Rewrite = (graph: Graph, editsOf: (source: ts.SourceFile) => readonly TextEdit[]) => Graph | undefined;

/**
 * The graph as the program's authors could have written it for the later stages, analyzed again: its literal eval texts
 * in their callers, then, in those texts too, its auto-accessors, the class declarations whose name is written, and what
 * `caller` and `arguments` of a function read. A step whose result fails the gates of a compile is left out.
 */
export function withWrittenForms(
  files: Record<string, string>,
  ast: MultiTypedAST,
  analyze: Analyze,
  options: Test262CompileOptions,
  importable: ReadonlySet<string>,
): Graph {
  // Rewrites replace text but keep the same keys. Keep the first spelling of a normalized path, as in the original scan.
  const sourceKeys = new Map<string, string>();
  for (const key of Object.keys(files)) {
    const path = normalizeMultiFileName(key);
    if (!sourceKeys.has(path)) sourceKeys.set(path, key);
  }
  const goalOf = ({ fileName }: ts.SourceFile): Test262CompileOptions =>
    importable.has(normalizeMultiFileName(fileName)) ? forModule(options) : options;
  const rewrite: Rewrite = (graph, editsOf) => {
    const made = written(graph, sourceKeys, editsOf, analyze);
    return made?.ast.sourceFiles.some((source) => sourceFailsCompileGates(source, made.ast, goalOf(source)))
      ? undefined
      : made;
  };
  const isOnlyScript = ownSources(ast.sourceFiles).length === 1 && !ast.sourceFiles.some(isModuleSourceFile);
  const inlined = withInlinedEvals({ files, ast, writtenOver: new Map() }, options, isOnlyScript, rewrite);
  const { names } = inlined.ast;
  const formEdits = (source: ts.SourceFile): readonly TextEdit[] => [
    // A function's frame starts before a class that is its first statement. The functions of other texts get none.
    ...(isOnlyScript && literalFunctionTexts(source).length === 0
      ? callerFrameEdits(source, (name) => checkerOracleOf(names).valueDeclarationOf(name))
 : []),
    ...autoAccessorEdits(source, names),
    ...classDeclarationEdits(source, names),
  ];
  return rewrite(inlined, formEdits) ?? inlined;
}

/**
 * The inlined texts themselves may replace the global `eval`, so check the first result before adding guards.
 * Track reads across all files, including calls left untouched. If no decision depended on this fact (e.g. only
 * `Function(body)` was rewritten), changing it cannot change the edits.
 */
function withInlinedEvals(
  asBefore: Graph,
  options: Test262CompileOptions,
  isOnlyScript: boolean,
  rewrite: Rewrite,
): Graph {
  // No candidate means both rewrites are empty, even if a different module replaces eval.
  // Avoid asking for binding facts for the whole graph in that case.
  if (!asBefore.ast.sourceFiles.some(mayInlineEvalText)) return asBefore;
  const facts = factsOf(asBefore.ast, options, isOnlyScript);
  const inlined = (pass: InlineEvalFacts) => rewrite(asBefore, (source) => inlinedEvalEdits(source, pass)) ?? asBefore;
  let consulted = false;
  const plain = inlined({
    ...facts,
    get mayReplaceEval() {
      consulted = true;
      return false;
    },
  });
  return consulted && mayReplaceEval(plain.ast) ? inlined({ ...facts, mayReplaceEval: true }) : plain;
}
