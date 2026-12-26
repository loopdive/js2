// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839, #8869) What a file itself shows about the types the compiler left open: a least fixpoint over the values
// that reach its names, properties, parameters and results. It starts from the types the compiler proves and trusts no
// annotation, so a binding it gives `number | string` never holds anything else. The file counts as the whole program.
import type ts from "typescript";
import { identifierValueSymbol } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import type { Audit } from "./audit.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE } from "./clock.js";
import { Evaluation } from "./evaluation.js";
import { isPrimitive, join, type Known, NONE, only } from "./known.js";
import { Names } from "./names.js";
import { isOnlyInt32 } from "./numbers.js";
import type { ProgramFlow } from "./program-flow.js";
import { onlyModule, type ProgramModules } from "./program-modules.js";
import { indexSources, isBinding, isFunction, type Solved } from "./source-index.js";

export interface KnownTypes {
  readonly flow: ProgramFlow;
  readonly sources: Iterable<ts.SourceFile>;
  /** What an expression, a name or a function has over all contexts; inside `flow.contexts.within`, in that one. */
  expression(node: ts.Expression): Known;
  declared(node: Solved): Known;
  /** The initializer that gives the variable the only value it ever gets. A read before it finds undefined. */
  onlyValue(name: ts.Identifier): ts.Expression | undefined;
  /** (#9178) `name` reads a `let`, `const` or class at the top of a file, and its declaration has run by then. */
  isInitialized(name: ts.Identifier): boolean;
  /** What the file declares the name with. */
  declarationOf(name: ts.Identifier): ts.Declaration | undefined;
  /** Whether there is one binding of the declaration, which all code of the file can reach. */
  isAtTop(declaration: ts.Declaration): boolean;
}

export interface Assumptions {
  readonly proven?: (node: ts.Node) => string | undefined;
  readonly isCompiled?: boolean;
  readonly isScript?: boolean;
  readonly modules?: ProgramModules;
  readonly audit?: Audit;
  /** How many calls the analysis follows before it gives up. */
  readonly mostCalls?: number;
}

/**
 * (#9445) Octane's programs take up to 6,000 calls and Acorn 31,000; a package that keeps every built-in in a table takes
 * millions, as each of them may be the setter that a store runs.
 */
export const MOST_CALLS = 200_000;

/** The compiler holds the value as such a type for a reason of its own where the file shows another one. */
export const contradicts = (type: string, { types, open }: Known): boolean =>
  !open && types.size > 0 && isPrimitive(type) && !types.has(type) && !(type === "number" && types.has("int32"));

/**
 * `proven`: the type that something else proves for a node, without TypeScript's types and without annotations.
 * (#8948) `isCompiled`: the file is compiled as a program of its own, so nobody calls a function that it neither calls
 * nor exports, as others may in a library, and what it exports as a function can only be called.
 * (#9045) `isScript`: the file is a script in spite of an `export`.
 * (#9165) `modules`: the program that the file is the entry of. Without it, the file counts as all of the program.
 */
export const knownTypes = (source: ts.SourceFile, checker: ts.TypeChecker, assumptions: Assumptions = {}): KnownTypes =>
  knownTypesWhile(() => true, source, checker, assumptions)!;

interface ProgramTypes {
  /** Nothing where the analysis gave up. */
  readonly types: KnownTypes | undefined;
  readonly isScript: boolean;
  readonly sources: ReadonlySet<ts.SourceFile>;
}

/** By the entry of a program: what is known of it, until the sealed classes have asked. */
const ofPrograms = new WeakMap<ts.SourceFile, ProgramTypes>();

/**
 * (#9652) What is known of a program with this entry. The analysis runs before the checker gets the types that
 * it proves, and is kept for those who ask later: it goes by the nodes, which are the same for both checkers.
 */
export function typesOfProgram(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  {
    proven,
    isScript = !api.isExternalModule(source),
    modules = onlyModule(source),
    // Names of a file that is a program of its own get their types only here, however long it takes.
    mostCalls = modules.sources.size > 1 ? MOST_CALLS : undefined,
  }: Pick<Assumptions, "proven" | "isScript" | "modules" | "mostCalls">,
): KnownTypes | undefined {
  const assumptions = { proven, isScript, modules, isCompiled: true, mostCalls };
  const types = knownTypesWhile(() => true, source, checker, assumptions);
  ofPrograms.set(source, { types, isScript, sources: modules.sources });
  return types;
}

/** What `typesOfProgram` found for `modules`, if it took them for the same program. It is handed over once. */
export function takeTypesOfProgram(
  { sources }: ProgramModules,
  entry: ts.SourceFile,
  isScript: boolean,
): Pick<ProgramTypes, "types"> | undefined {
  const known = ofPrograms.get(entry);
  ofPrograms.delete(entry);
  const isSame =
    known?.isScript === isScript &&
    known.sources.size === sources.size &&
    [...sources].every((each) => known.sources.has(each));
  return isSame ? known : undefined;
}

/**
 * The same, or undefined as soon as `isUseful` denies it: a refusal only ever gets more reasons, so a caller can tell
 * long before the end that nothing it wants will come of it. It is asked after each round; what only an export reaches
 * has run after those from outside.
 */
export function knownTypesWhile(
  isUseful: (flow: ProgramFlow, hasRunFromOutside: boolean) => boolean,
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  {
    proven,
    isCompiled = false,
    isScript = !api.isExternalModule(source),
    modules = onlyModule(source),
    audit,
    mostCalls = Number.POSITIVE_INFINITY,
  }: Assumptions = {},
): KnownTypes | undefined {
  const index = indexSources(source, checker, isScript, modules, audit !== undefined);
  const refine = (node: ts.Node, value: Known): Known => {
    const type = proven?.(node);
    if (type === undefined) return value;
    const held = type === "void" ? "undefined" : type;
    if (contradicts(held, value) || (held === "number" && isOnlyInt32(value))) return value;
    if (isPrimitive(held)) return only(held);
    return value.open ? { types: new Set([...value.types, held]) } : value;
  };
  const evaluation = new Evaluation(
    source,
    modules,
    checker,
    refine,
    (flow) => new Names(flow, checker, index, refine, isCompiled),
    isScript,
    audit,
  );
  const { flow, names } = evaluation;
  flow.callsLeft = mostCalls;
  const functions = index.nodes.filter(isFunction);
  const isLibrary = !isCompiled && api.isExternalModule(source) && index.hasExports;
  /** Whether the rounds went on to the end. */
  const settle = (hasRunFromOutside: boolean): boolean => {
    for (let before = -1; before !== flow.growth.count; ) {
      before = flow.growth.count;
      flow.growth.round++;
      if (audit) flow.outside.gatherShared();
      evaluation.round(functions);
      if (flow.callsLeft <= 0 || !isUseful(flow, hasRunFromOutside)) return false;
    }
    return true;
  };
  // What is handed out here is called by others once the file has run, or by code that can run at any time.
  const since = index.isDynamic ? BEFORE_THE_FILE : AFTER_THE_FILE;
  for (let before = -1; before !== flow.growth.count; ) {
    if (!settle(before >= 0)) return undefined;
    before = flow.growth.count;
    flow.growth.round++;
    flow.outside.callFromOutside();
    if (flow.callsLeft <= 0) return undefined;
    if (before !== flow.growth.count) continue;
    for (const fn of functions) {
      const isCalled = isLibrary && flow.contexts.each(fn, () => flow.functions.isReached(fn)).some(Boolean);
      const objects = only(...flow.contexts.each(fn, () => flow.madeAt(fn, "function")).filter((made) => !!made));
      // `with` or `eval` can call anything, and what a library never calls itself is there for others to call.
      flow.clock.at(since, () => {
        if (index.isDynamic) flow.outside.handOutLoose(objects);
        else if (isLibrary && !isCalled) flow.outside.handOut(objects);
      });
    }
  }
  return {
    flow,
    sources: modules.sources,
    expression: (node) => evaluation.valueHere(node),
    declared: (node) => {
      const declared = (): Known | undefined => {
        if (isFunction(node)) return flow.functions.isReached(node) ? flow.functions.resultOf(node) : undefined;
        return isBinding(node) ? names.declared(node) : undefined;
      };
      return join(...flow.contexts.each(node, declared).map((known) => known ?? NONE));
    },
    declarationOf(name) {
      const symbol = evaluation.symbolOf(name);
      return symbol && evaluation.isOwn(symbol) ? symbol.valueDeclaration : undefined;
    },
    isAtTop: index.isAtTop,
    isInitialized: (name) => names.isInitialized(name),
    onlyValue(name) {
      const symbol = evaluation.imported(identifierValueSymbol(checker, name));
      const declaration = symbol?.valueDeclaration;
      return declaration && api.isVariableDeclaration(declaration) && names.hasOneValue(symbol, name)
        ? declaration.initializer
        : undefined;
    },
  };
}
