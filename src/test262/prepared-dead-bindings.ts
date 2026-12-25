// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompileOptions } from "../index.js";
import type { analyzeMultiSource } from "../checker/index.js";
import { sourceFailsCompileGates } from "../compiler.js";
import { multiFileScriptKind, normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { UNRESOLVED_NAME_DIAG_CODES } from "../compiler/import-manifest.js";
import { preparedEntrySourceGoal } from "../compiler/prepared-code-strictness.js";
import { constantStringValue } from "../shared/literal-string-value.js";
import { heldConstructorTexts } from "../ir/eval/function-constructor-calls.js";
import { functionSubclassTexts } from "../ir/eval/function-subclasses.js";
import { literalFunctionSiteTexts } from "../ir/eval/function-site-texts.js";
import { literalEvalSite, rejectsEvalSite } from "../ir/eval/literal-eval-site.js";
import { withoutUnreachedDeclarations } from "../compiler/unreached-declarations.js";
import { sourceEarlyErrors } from "../compiler/prepared-pipeline-boundary.js";
import { elideDeadTopLevelBindings, type LiteralDynamicTexts } from "../deadcode-elide.js";
import { type CompileTargetProfile, preparedBackendTarget } from "../target-profile.js";
import { ts } from "../ts-api.js";

type Analysis = ReturnType<typeof analyzeMultiSource>;

/**
 * The early errors are walked under the Script goal (as the test262 runner states it) and the Module goal, whatever
 * the options state. Each walk misses errors the other finds: `import.meta` is reported only under the Script goal;
 * `await 0` in a plain function only under the Module goal, because the Script walk tolerates one function level
 * for the runner's synthetic test wrapper, yet node rejects it in a Script too. Pinning an error the program's
 * real goal does not have only keeps a dead binding, so the union is the fail-closed choice.
 */
const GOAL_WALKS: readonly Partial<CompileOptions>[] = [
  { scriptGoal: true, inferModuleStrictArguments: false },
  { scriptGoal: false, inferModuleStrictArguments: true },
];

/**
 * An unresolved name is a ReferenceError where it is evaluated, which a dead binding never is, so dropping it loses no
 * early error. 18004 is the same for a shorthand property (`{ x }`).
 */
const NO_EARLY_ERROR_CODES: ReadonlySet<number> = new Set([...UNRESOLVED_NAME_DIAG_CODES, 18004]);

/**
 * Where the unelided source carries a frontend error: its TypeScript diagnostics (syntactic and, unless skipped,
 * semantic, an unresolved name aside) and its ES early errors (`GOAL_WALKS`). Pinning more than the gate rejects only keeps a dead binding.
 * Undefined when an error in the source has no position, so no statement can be shown free of one.
 */
function frontendErrorOffsets(
  source: ts.SourceFile,
  scriptKind: ts.ScriptKind,
  analysis: Analysis,
  options: CompileOptions,
): number[] | undefined {
  const offsets: number[] = [];
  for (const diagnostic of [...analysis.syntacticDiagnostics, ...analysis.diagnostics]) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error || diagnostic.file !== source) continue;
    if (NO_EARLY_ERROR_CODES.has(diagnostic.code)) continue;
    if (diagnostic.start === undefined) return undefined;
    offsets.push(diagnostic.start);
  }
  for (const goal of GOAL_WALKS) {
    // Each walk parses the text afresh and discards the parse. The detector memoizes per node (strict mode, the
    // Module-goal mark); a walk under another goal than the real gate's, on the real gate's SourceFile, left
    // answers the gate then read (review round 4: `var l = 010` passed under the Module goal).
    const parse = ts.createSourceFile(source.fileName, source.text, ts.ScriptTarget.Latest, true, scriptKind);
    for (const error of sourceEarlyErrors(parse, { ...options, ...goal }))
      offsets.push(parse.getPositionOfLineAndCharacter(error.line - 1, error.column - 1));
  }
  return offsets;
}

/**
 * (#9577) `files` without what no module reaches, and `files` itself when everything is reached. An error of the
 * program is one whether its code runs or not, so a file that does not compile keeps all of its text.
 */
function withoutUnreached(
  files: Record<string, string>,
  analysis: Analysis,
  options: CompileOptions,
  importable: ReadonlySet<string> | undefined,
): Record<string, string> {
  const { sourceFiles, entryFile } = analysis;
  const texts = withoutUnreachedDeclarations(sourceFiles, entryFile, !!importable?.size);
  if (texts.size === 0 || [...texts.keys()].some((source) => sourceFailsCompileGates(source, analysis, options)))
    return files;
  const byName = new Map([...texts].map(([{ fileName }, text]) => [fileName, text]));
  return Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name, byName.get(normalizeMultiFileName(name)) ?? text]),
  );
}

/**
 * What the program can do without: the declarations of its modules that nothing reaches, and the dead bindings of a
 * one-source program.
 */
export function elideDeadCode(
  files: Record<string, string>,
  analysis: Analysis,
  profile: CompileTargetProfile,
  options: CompileOptions,
  importable?: ReadonlySet<string>,
): Record<string, string> {
  // The positions stay, so the errors of `analysis` stand where they are in what is left.
  return elideDeadBindings(withoutUnreached(files, analysis, options, importable), analysis, profile, options, importable);
}

/**
 * #7354 F0 — the ordinary compile's #3418 dead-binding elision on the strict Prepared front door, so a test262
 * runtime-shim binding a test never names (`print`, `$262`) does not have to lower. It decides on the analysis of
 * the UNELIDED graph and keeps every statement that holds a frontend error there: dropping one would drop the only
 * evidence of a SyntaxError (`var g = function () { l: l: ; };`). Only a one-source graph: a Script `var` of one
 * source can be read by another, which this per-text pass cannot see; (#8894) a module of `importable` keeps the names
 * its text holds. Blanking is same-length, so positions,
 * origins and diagnostics stay the supplied source's. Returns `files` itself when nothing is dropped.
 */
function elideDeadBindings(
  files: Record<string, string>,
  analysis: Analysis,
  profile: CompileTargetProfile,
  options: CompileOptions,
  importable: ReadonlySet<string> = new Set(),
): Record<string, string> {
  const [names, modules] = [false, true].map((module) =>
    Object.keys(files).filter((name) => importable.has(normalizeMultiFileName(name)) === module),
  ) as [string[], string[]];
  const source = analysis.entryFile;
  // Context-owned Script vars stay observable from later Scripts, so their programs keep every binding.
  if (names.length !== 1 || !source || options.standaloneScriptVarBindings) return files;
  const file = names[0]!;
  const scriptKind = multiFileScriptKind(normalizeMultiFileName(file));
  const pinned = frontendErrorOffsets(source, scriptKind, analysis, options);
  if (!pinned) return files;
  const goal = preparedEntrySourceGoal(options);
  const observeScriptVars =
    preparedBackendTarget(profile.target) === "standalone" &&
    (goal === "script" || (goal !== "module" && !ts.isExternalModule(source)));
  const texts = foldsLiteralEvalAdditions(profile, options) ? PREPARED_LITERAL_TEXTS : undefined;
  const elided = elideDeadTopLevelBindings(files[file]!, scriptKind, pinned, observeScriptVars, texts);
  const kept = elided.elided.some((name) => modules.some((module) => files[module]!.includes(name)));
  return elided.elided.length === 0 || kept ? files : { ...files, [file]: elided.source };
}

/**
 * (#8134) The text a literal eval site runs: none where PerformEval rejects it, so its names keep no binding alive. A
 * text that only its caller's bindings reject keeps them.
 */
function preparedLiteralEvalText(argument: ts.Expression): string | undefined {
  const text = constantStringValue(argument);
  const site = ts.isCallExpression(argument.parent) ? literalEvalSite(argument.parent) : undefined;
  return site && !site.callerRejects && rejectsEvalSite(argument.parent as ts.CallExpression, site) ? "" : text;
}

/**
 * The texts the lane's literal sites run: (#8141) a `Function` site's pieces are the ToString of literal primitives,
 * and none where CreateDynamicFunction rejects them.
 */
const PREPARED_LITERAL_TEXTS: LiteralDynamicTexts = {
  eval: preparedLiteralEvalText,
  function: literalFunctionSiteTexts,
  heldConstructor: (site) => heldConstructorTexts(site)?.texts ?? functionSubclassTexts(site),
};

/** The lane whose literal eval sites fold string additions (`programLiteralDynamicCode`): a standalone JS Script. */
function foldsLiteralEvalAdditions(profile: CompileTargetProfile, options: CompileOptions): boolean {
  return (
    options.allowJs === true &&
    preparedBackendTarget(profile.target) === "standalone" &&
    preparedEntrySourceGoal(options) === "script"
  );
}
