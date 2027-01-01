// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839, #8869) What a file itself shows about the types the compiler left open: a least fixpoint over the values
// that reach its names, properties, parameters and results. It starts from the types the compiler proves and trusts no
// annotation, so a binding it gives `number | string` never holds anything else. The file counts as the whole program.
import type ts from "typescript";
import { buildLimits } from "../../../shared/contracts/build-preference.js";
import { ts as api } from "../../../ts-api.js";
import type { AnalysisWork } from "./analysis-work.js";
import type { Audit } from "./audit.js";
import { CallLimit } from "./call-limit.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE } from "./clock.js";
import { functionsWithDynamicCode } from "./dynamic-code.js";
import { Evaluation } from "./evaluation.js";
import { isNumber, isPrimitive, join, type Known, NONE, only, onlyHolds, withoutLeadingTexts } from "./known.js";
import { symbolNamed } from "./name-symbols.js";
import { Names } from "./names.js";
import type { ProgramFlow } from "./program-flow.js";
import type { Key } from "./objects.js";
import { Receivers } from "./receivers.js";
import { onlyModule, type ProgramModules } from "./program-modules.js";
import type { LexicalDeclaration } from "./first-store.js";
import { indexSources, isBinding, isFunction, type Solved } from "./source-index.js";

export interface KnownTypes {
  readonly flow: ProgramFlow;
  readonly sources: ReadonlySet<ts.SourceFile>;
  /** Whether the analysis has seen the code at `node`: not in a library that the compiler adds to the program (#8635). */
  covers(node: ts.Node): boolean;
  /** What an expression, a name or a function has over all contexts; inside `flow.contexts.within`, in that one. */
  expression(node: ts.Expression): Known;
  declared(node: Solved): Known;
  /** The keys that the access can spell: none where no value reaches it. */
  keysOf(node: ts.ElementAccessExpression): readonly Key[];
  /** The initializer that gives the variable the only value it ever gets. A read before it finds undefined. */
  onlyValue(name: ts.Identifier): ts.Expression | undefined;
  /** (#9178) `name` reads a `let`, `const` or class at the top of a file, and its declaration has run by then. */
  isInitialized(name: ts.Identifier): boolean;
  /** (#10808) Whether the declaration of the `let`, `const` or class in a function has run wherever code uses it. */
  runsFirst(declaration: LexicalDeclaration): boolean;
  /** What the file declares the name with. */
  declarationOf(name: ts.Identifier): ts.Declaration | undefined;
  /** Whether the program declares the name in any scope. */
  isDeclaredSomewhere(name: string): boolean;
  /** Whether there is one binding of the declaration, which all code of the file can reach. */
  isAtTop(declaration: ts.Declaration): boolean;
  /** (#10233) Whether the names of the file count as open only because another file runs code that it does not spell. */
  isDynamicOnlyElsewhere(source: ts.SourceFile): boolean;
}

export interface Assumptions {
  readonly proven?: (node: ts.Node) => string | undefined;
  readonly isCompiled?: boolean;
  readonly isScript?: boolean;
  readonly modules?: ProgramModules;
  readonly guardsKeys?: boolean;
  readonly suppliedGlobals?: readonly string[];
  readonly hasLibrary?: boolean;
  readonly keepsBuiltIns?: boolean;
  readonly audit?: Audit;
  /** (#10944) The classes whose objects are told apart by the `new` that makes them. */
  readonly holders?: ReadonlySet<ts.Node>;
  /** How many calls the analysis follows before it gives up. */
  readonly mostCalls?: number;
  /** What earlier analyses of the program found to run (`GivenUp`). This one adds to it. */
  readonly dynamicCodeThatRuns?: Set<string>;
  /** Counts what the analysis does, for a report. */
  readonly work?: AnalysisWork;
}

/** The compiler holds the value as such a type for a reason of its own where the file shows another one. */
export const contradicts = (type: string, { types, open }: Known): boolean =>
  !open && types.size > 0 && isPrimitive(type) && !types.has(type) && !(type === "number" && [...types].some(isNumber));

/**
 * `proven`: the type that something else proves for a node, without TypeScript's types and without annotations. For a
 * parameter, that is all it ever holds; for the name in its declaration (#9876), only what the calls pass.
 * (#8948) `isCompiled`: the file is compiled as a program of its own, so nobody calls a function that it neither calls
 * nor exports, as others may in a library, and what it exports as a function can only be called.
 * (#9045) `isScript`: the file is a script in spite of an `export`.
 * (#9165) `modules`: the program that the file is the entry of. Without it, the file counts as all of the program.
 * (#9512) `guardsKeys`: a key that the source does not spell finds no built-in, but undefined (`CompileOptions.guardKeys`).
 * (#9755) `suppliedGlobals`: what code outside the analysis has defined on the global object before the program runs.
 * (#10151) `hasLibrary`: a library's code runs with the file, and may store in the objects that it gets.
 * (#9664) `keepsBuiltIns`: it is proven that such code leaves the built-ins of the language as they are.
 */
export const knownTypes = (source: ts.SourceFile, checker: ts.TypeChecker, assumptions: Assumptions = {}): KnownTypes =>
  knownTypesWhile(() => () => true, source, checker, assumptions)!;

/** For who analyses without a build, or finds the types of its exports, which no preference changes (#10686). */
export const MOST_CALLS = buildLimits(undefined).analyzedCalls;

/** The same; undefined where that takes too long. */
export const knownTypesInTime = (
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  assumptions: Assumptions,
): KnownTypes | undefined =>
  knownTypesWhile(() => () => true, source, checker, { mostCalls: MOST_CALLS, ...assumptions });

/** Whether the analysis goes on: false as soon as it is known that nothing the caller wants will come of it. */
type IsUseful = (flow: ProgramFlow, hasRunFromOutside: boolean) => boolean;

/**
 * The same, or undefined as soon as `IsUseful` denies it: a refusal only ever gets more reasons, so a caller can tell
 * long before the end that nothing it wants will come of it. It is asked after each round; what only an export reaches
 * has run after those from outside. `start` gives it for each analysis: there can be several
 * (#10182, #10161).
 */
export function knownTypesWhile(
  start: () => IsUseful,
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  assumptions: Assumptions = {},
): KnownTypes | undefined {
  const { isScript = !api.isExternalModule(source), modules = onlyModule(source), audit } = assumptions;
  const { mostCalls = Number.POSITIVE_INFINITY, dynamicCodeThatRuns = new Set() } = assumptions;
  const run = (goesOn: () => IsUseful, runsDynamicCode: boolean, followsKeys = true): KnownTypes | undefined => {
    const limit = new CallLimit(mostCalls, followsKeys);
    if (audit) audit.limit = limit;
    const found = knownTypesOf(goesOn(), source, checker, {
      ...assumptions,
      isScript,
      modules,
      runsDynamicCode,
      limit,
    });
    return limit.endedByKeys ? run(goesOn, runsDynamicCode, false) : found;
  };
  const dynamic = audit ? undefined : functionsWithDynamicCode(modules.sources, isScript);
  // More runs where others can call what the file declares.
  const keyOf = (fn: ts.Node): string => [assumptions.isCompiled, fn.getSourceFile().fileName, fn.getText()].join("\n");
  if (!dynamic || dynamic.some((fn) => dynamicCodeThatRuns.has(keyOf(fn)))) return run(start, true);
  let doesRun = false;
  // (#10182) The first analysis leaves such code out, and goes on until it turns out to run.
  const untilItRuns = (): IsUseful => {
    const isUseful = start();
    return (flow, hasRunFromOutside) => {
      const running = dynamic.find((fn) => flow.functions.isEverReached(fn));
      if (running) dynamicCodeThatRuns.add(keyOf(running));
      doesRun = running !== undefined;
      return !doesRun && isUseful(flow, hasRunFromOutside);
    };
  };
  const found = run(untilItRuns, false);
  return doesRun ? run(start, true) : found;
}

/** What differs between the analyses of one program. */
interface Attempt {
  readonly runsDynamicCode: boolean;
  readonly limit: CallLimit;
}

function knownTypesOf(
  isUseful: IsUseful,
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  {
    proven,
    isCompiled = false,
    isScript,
    modules,
    runsDynamicCode,
    guardsKeys = false,
    suppliedGlobals = [],
    hasLibrary = false,
    keepsBuiltIns = !hasLibrary,
    audit,
    holders,
    limit,
    work,
  }: Assumptions & Required<Pick<Assumptions, "isScript" | "modules">> & Attempt,
): KnownTypes | undefined {
  const index = indexSources(source, checker, isScript, modules, { isAudit: audit !== undefined, runsDynamicCode });
  const refine = (node: ts.Node, found: Known): Known => {
    const value = audit ? audit.seen(node, found) : found;
    const type = proven?.(node);
    if (type === undefined) return value;
    const held = type === "void" ? "undefined" : type;
    if (contradicts(held, value) || (held === "number" && onlyHolds(value, isNumber))) return value;
    if (isPrimitive(held)) return only(held);
    return value.open ? { types: new Set([...value.types, held]) } : value;
  };
  const evaluation = new Evaluation(
    source,
    modules,
    checker,
    refine,
    (flow) => new Names(flow, checker, index, refine, isCompiled, new Set(suppliedGlobals)),
    isScript,
    guardsKeys,
    limit,
    audit,
  );
  const { flow, names } = evaluation;
  flow.outside.mayStore = hasLibrary;
  flow.outside.keepsBuiltIns = keepsBuiltIns;
  // (#10829) This accessor of js2 asks `Date.now` and `performance.now`, in whose places the program may have put its own.
  if (index.isMentioned("timeOrigin")) flow.outside.call(NONE, { listed: [] });
  work?.startOver();
  flow.work = work;
  if (holders) flow.receivers = new Receivers(flow, holders);
  const functions = index.nodes.filter(isFunction);
  const isLibrary = !isCompiled && api.isExternalModule(source) && index.hasExports;
  // Both the declaration pass and the whole-program pass see the same standalone script.
  const closedScript =
    isScript && !index.hasExports && !index.isDynamic && !audit && !hasLibrary && suppliedGlobals.length === 0;
  let hasRunFromOutside = false;
  /** Whether the rounds went on until one added nothing. All walk all code for an audit, else the first where `isFull`. */
  const settle = (isFull: boolean): boolean => {
    for (let before = -1, isFirst = true; before !== flow.growth.count; isFirst = false) {
      before = flow.growth.count;
      flow.growth.round++;
      if (audit) flow.outside.gatherShared();
      evaluation.round(functions, audit !== undefined || (isFull && isFirst));
      if (limit.left <= 0 || !isUseful(flow, hasRunFromOutside)) return false;
    }
    return true;
  };
  // What is handed out here is called by others once the file has run, or by code that can run at any time.
  const since = index.isDynamic ? BEFORE_THE_FILE : AFTER_THE_FILE;
  /** Whether that added nothing. */
  const runFromOutside = (): boolean => {
    const before = flow.growth.count;
    flow.growth.round++;
    flow.outside.callFromOutside(closedScript);
    hasRunFromOutside = true;
    if (before !== flow.growth.count) return false;
    for (const fn of functions) {
      const isCalled = isLibrary && flow.functions.isEverReached(fn);
      const objects = only(...flow.contexts.each(fn, () => flow.madeAt(fn, "function")).filter((made) => !!made));
      // `with` or `eval` can call anything, and what a library never calls itself is there for others to call.
      flow.clock.at(since, () => {
        if (index.isDynamic) flow.outside.handOutLoose(objects);
        else if (isLibrary && !isCalled) flow.outside.handOut(objects);
      });
    }
    return before === flow.growth.count;
  };
  // The last round walks all code and adds nothing, so that no result depends on what each part of it seemed to read.
  for (let isFull = false; ; ) {
    const before = flow.growth.count;
    if (!settle(isFull)) return undefined;
    if (isFull && before === flow.growth.count && !audit?.settle()) break;
    isFull = runFromOutside();
    if (limit.left <= 0) return undefined;
    if (isFull && audit && evaluation.tested.hasAll && !audit.settle()) break;
    evaluation.tested.hasAll ||= isFull;
  }
  return {
    flow,
    sources: modules.sources,
    covers: (node) => modules.sources.has(node.getSourceFile()),
    expression: (node) => withoutLeadingTexts(evaluation.valueHere(node)),
    keysOf: (node) => evaluation.keysHere(node.argumentExpression),
    declared: (node) => {
      const declared = (): Known | undefined => {
        if (isFunction(node)) return flow.functions.isReached(node) ? flow.functions.resultOf(node) : undefined;
        return isBinding(node) ? names.declared(node) : undefined;
      };
      return withoutLeadingTexts(join(...flow.contexts.each(node, declared).map((known) => known ?? NONE)));
    },
    declarationOf(name) {
      const symbol = evaluation.symbolOf(name);
      return symbol && evaluation.isOwn(symbol) ? symbol.valueDeclaration : undefined;
    },
    isDeclaredSomewhere: (name) => names.isDeclaredSomewhere(name),
    isAtTop: index.isAtTop,
    isDynamicOnlyElsewhere: index.isDynamicOnlyElsewhere,
    isInitialized: (name) => names.isInitialized(name),
    runsFirst: index.runsFirst,
    onlyValue(name) {
      const symbol = evaluation.imported(symbolNamed(checker, name));
      const declaration = symbol?.valueDeclaration;
      return declaration && api.isVariableDeclaration(declaration) && names.hasOneValue(symbol, name)
        ? declaration.initializer
        : undefined;
    },
  };
}
