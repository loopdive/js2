// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8606) What the compiler assumes about the whole program because it has read every source. A library compiled on its
 * own (#8374) cannot read its consumer, so the two must agree on these facts. The group a fact stands in says how.
 */
import { ts } from "../../ts-api.js";
import { PRIMITIVE_OBJECT_CONSTRUCTORS } from "../../runtime/contracts/primitive-object-constructors.js";
import { isClassDefinition } from "../../shared/class-syntax.js";
import { isNewTargetObserver } from "../../shared/new-target-reads.js";
import { hasDynamicScope, isNonReferenceName } from "../../shared/binding-writes.js";
import { lazily } from "../../shared/lazily.js";
import type { RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import { isDirectMathCallee } from "../realm/math-method-table.js";
import {
  isReceiverBindingFunction,
  ownThisEscapes,
  receiverValueEscapes,
  scriptThisEscapes,
  readsAmbientThisGlobal,
} from "../../shared/body-references-own-this.js";
import { runsAfterUnseenCode, sourceRunsDynamicCode } from "../../shared/intrinsic-prototype-writes.js";
import { materializesStableArguments, readsOwnArgumentsEntry } from "../analysis/ast-scope.js";
import { readsCatchPayload } from "../bindings/catch-payload.js";
import { isClassMemberDeclaration } from "../classes/class-values.js";
import type { ProgramObjectFacts } from "../classes/sealed-program.js";
import {
  functionSources,
  literalDynamicCodeCallees,
  literalEvalSites,
  type LiteralDynamicCodeSites,
} from "../eval/literal-dynamic-code.js";
import type { CodeStrictness } from "../from-ast.js";
import type { SourceGoalPlan, TopLevelThisPlan } from "../functions/this-binding.js";
import { makeIrAmbientBindingPredicate } from "../modules/module-bindings.js";
import { usesSuperProperty } from "../objects/super-syntax.js";
import { programObjects, type ProgramLane } from "../objects/source-plain-objects.js";
import { callsBuiltinsThroughValues, type ProgramObjects } from "../program/dynamic-value-kinds.js";
import { WHOLE_RUNTIME_OBJECTS } from "../program/whole-runtime-objects.js";
import {
  foldsBuiltinMember,
  mayWriteGlobalKey,
  pristineBuiltinGlobal,
  replacesGlobalFunction,
} from "../realm/builtin-global-binding.js";
import { GLOBAL_ALIASES } from "../realm/name-writes.js";
import type { SurveyedGlobals } from "../realm/realm-static-call.js";
import {
  isCompiledAhead,
  isLibrarySource,
  isOnCompiledLibrary,
  perPart,
  standsApart,
} from "../realm-library/program-parts.js";

export interface ProgramFacts {
  /**
   * What the program's realm and objects hold: a consumer takes its library's. `ProgramObjects` also says what the
   * sources do that the realm cannot serve (a `Symbol` it does not hold): there a consumer answers for itself.
   */
  readonly held: ProgramObjects;
  /**
   * What the code provides for because some source needs it, so both set it. In vain it costs code, and `catches` and
   * `observesNewTarget` also refuse or abort what is not built for that case.
   */
  readonly costs: ProgramCosts;
  /**
   * What code relies on no source doing. Asked of each text alone; where the library may do it, its consumer may not
   * rely on it either.
   */
  readonly absent: ProgramAbsences & {
    /** (#7363 A4) True where it is not absent ({@link receiverBindings}). */
    readonly ambientThisMayBeGlobal: boolean;
  };
}

interface ProgramCosts {
  /** (#7557) A call through a value may reach a built-in. It needs the dispatcher, as a source closure's does: it implies `held.functions`. */
  readonly valueCallsReachBuiltins: boolean;
  /** Some source reads a catch binding (`readsCatchPayload`). */
  readonly catches: boolean;
  /** A class or a function that reads `new.target` ({@link receiverBindings}). */
  readonly observesNewTarget: boolean;
  /** A function expression or class member binds its own `this`. */
  readonly closuresBindReceivers: boolean;
  /** A function reads the argument count and extras of its entry. */
  readonly closuresReadArgumentsEntry: boolean;
}

const WHOLE_RUNTIME_COSTS: ProgramCosts = {
  valueCallsReachBuiltins: true,
  catches: true,
  observesNewTarget: true,
  closuresBindReceivers: true,
  closuresReadArgumentsEntry: true,
};

/** The startup Script installs its global properties. Eval and function texts share its realm. */
export function globalObjectPlan(
  ownStartup: readonly ts.SourceFile[],
  beside: readonly ts.SourceFile[],
  sourceGoal: SourceGoalPlan,
  literalCode: LiteralDynamicCodeSites,
  native: boolean,
) {
  const globalEvalSources = new Set(literalCode.evalCalls.values());
  const literalFunctions = new Set(functionSources(literalCode));
  const entry = ownStartup[0];
  const isScript = entry !== undefined && sourceGoal(entry) === "script";
  const onlyEntryAnd = (sources: ReadonlySet<ts.SourceFile>): boolean =>
    beside.every((source) => source === entry || sources.has(source));
  const onlyFunctionTexts = !globalEvalSources.size && onlyEntryAnd(literalFunctions);
  const scriptReceiverWrites = isScript && onlyFunctionTexts;
  // (#9033) A module declares no property of the global object, so the modules of a program can share one plan.
  const startsModules = ownStartup.length > 1 && ownStartup.every((source) => sourceGoal(source) !== "script");
  const ownsGlobalObject =
    native && (startsModules || (ownStartup.length === 1 && (onlyEntryAnd(globalEvalSources) || onlyFunctionTexts)));
  return { entry, isScript, literalFunctions, scriptReceiverWrites, ownsGlobalObject };
}

interface ProgramAbsences {
  readonly globals: SurveyedGlobals;
  /** (#7773, #7713) The identifier is the primordial `Symbol` ({@link programIsolatesSymbol}). */
  readonly isolatedSymbolBinding: (node: ts.Identifier) => boolean;
}

/** What the analysis of objects proves of the built-ins. */
type KeptMethods = Pick<ProgramObjectFacts, "objectMethods" | "keptMathMethods" | "keepsConsoleMethods">;

/**
 * The absences the script variables are planned from, before the rest of the facts. (#7672) A `var` in `repeatedGlobals`
 * leaves its global unchanged. (#8373) Each part of the program is asked alone.
 */
export function programAbsences(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  sourceGoal: SourceGoalPlan,
  functionObjects: boolean,
  repeatedGlobals: RepeatedGlobals,
  { objectMethods, keptMathMethods, keepsConsoleMethods }: KeptMethods = {},
  hasRealmConsole = false,
): ProgramAbsences {
  const pristine = pristineBuiltinGlobal(checker, sourceFiles, repeatedGlobals);
  const folds = foldsBuiltinMember(checker, sourceFiles, repeatedGlobals, objectMethods?.keys);
  // Code made from text, or in a scope that text can change, is outside of what the program's flow proves.
  const runsUnseenCode = lazily(() =>
    sourceFiles.some((file) => runsAfterUnseenCode(file) || sourceRunsDynamicCode(file) || hasDynamicScope(file)),
  );
  // A library can install its own console for formatting objects. Its writes are analyzed apart from the program.
  const hasLibrary = lazily(() =>
    sourceFiles.some((file) => standsApart(file) || isCompiledAhead(file) || isOnCompiledLibrary(file)),
  );
  const foldsConsole = (node: ts.Identifier): boolean =>
    hasRealmConsole &&
    !hasLibrary() &&
    !runsUnseenCode() &&
    (folds(node) || (keepsConsoleMethods === true && pristine(node)));
  const callsKeptMath = ({ parent }: ts.Identifier): boolean =>
    ts.isPropertyAccessExpression(parent) &&
    isDirectMathCallee(parent) &&
    keptMathMethods?.has(parent.name.text) === true;
  const foldsMember = (node: ts.Identifier): boolean =>
    node.text === "console"
      ? foldsConsole(node)
      : folds(node) || (callsKeptMath(node) && pristine(node) && !runsUnseenCode());
  const globals: SurveyedGlobals = {
    isPristineGlobal: pristine,
    foldsBuiltinMember: foldsMember,
    replacesFunction: (name) => replacesGlobalFunction(checker, sourceFiles, name),
  };
  const symbolIsIsolated = perPart(sourceFiles, (part) => {
    const isolated = programIsolatesSymbol(checker, part, sourceGoal);
    return () => isolated;
  });
  return {
    globals,
    isolatedSymbolBinding: (node) =>
      functionObjects && node.text === "Symbol" && globals.isPristineGlobal(node) && symbolIsIsolated(node),
  };
}

/**
 * (#7260, #7354 C2) The strictness of a piece of code, and where function values bind `this` (`bindsThis`), that of a
 * function that reads its own.
 */
export const boundCodeStrictness =
  (
    codeStrictness: ProgramLane["codeStrictness"],
    bindsThis: boolean,
    receiverFree: (code: ts.Node) => boolean,
  ): CodeStrictness =>
  (code) => {
    const functionCodeStrict = codeStrictness?.(code);
    return bindsThis &&
      functionCodeStrict !== undefined &&
      isReceiverBindingFunction(code) &&
      !receiverFree(code) &&
      (readsAmbientThisGlobal(code) || usesSuperProperty(code))
      ? { functionCodeStrict, ambientThisStrict: functionCodeStrict }
      : { functionCodeStrict };
  };

/** What the facts are read from: the sources, and what is known about them before the facts. */
export interface ProgramFactsInput {
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly literalCode: LiteralDynamicCodeSites;
  readonly absent: ProgramAbsences;
  /** The target has function objects. */
  readonly functionObjects: boolean;
  /** The program reads one of its functions as a value. */
  readonly holdsFunctionValues: boolean;
  /** The function takes no receiver, though its code may read `this`. */
  readonly receiverFree: (code: ts.Node) => boolean;
  readonly topLevelThis: TopLevelThisPlan;
  readonly resolvesScriptVar: ((node: ts.Identifier) => boolean) | undefined;
  readonly lane: ProgramLane;
  /** (#8635) The program is a library, or is on top of one: another text makes objects and calls functions too. */
  readonly wholeRuntime: boolean;
}

export function programFacts({
  checker,
  sourceFiles,
  literalCode,
  absent,
  functionObjects,
  holdsFunctionValues,
  receiverFree,
  topLevelThis,
  resolvesScriptVar,
  lane,
  wholeRuntime,
}: ProgramFactsInput): ProgramFacts {
  const spelled = programObjects(
    sourceFiles,
    holdsFunctionValues,
    absent.globals,
    topLevelThis,
    absent.isolatedSymbolBinding,
    resolvesScriptVar,
    lane,
  );
  if (wholeRuntime)
    return {
      // (#9595) The library holds promises that wait, so the host of each program on it is asked to wake that.
      held: { ...spelled, ...WHOLE_RUNTIME_OBJECTS, ...(lane.yieldsToHost ? { yieldsToHost: true } : {}) },
      costs: WHOLE_RUNTIME_COSTS,
      absent: { ...absent, ambientThisMayBeGlobal: true },
    };
  const valueCallsReachBuiltins = functionObjects && callsBuiltinsThroughValues(spelled);
  const functions = spelled.functions || valueCallsReachBuiltins;
  const {
    coercesReceiver,
    ambientThisMayBeGlobal,
    observesNewTarget,
    closuresBindReceivers,
    closuresReadArgumentsEntry,
  } = receiverBindings(
    checker,
    sourceFiles,
    boundCodeStrictness(lane.codeStrictness, functionObjects && functions, receiverFree),
    literalCode,
  );
  return {
    // A sloppy receiver binding can produce the realm global object or a primitive wrapper (OrdinaryCallBindThis).
    held: coercesReceiver
      ? {
          ...spelled,
          functions,
          present: true,
          globalObject: true,
          wrappers: new Set(PRIMITIVE_OBJECT_CONSTRUCTORS),
          mayHoldStringObjects: true,
        }
      : { ...spelled, functions },
    costs: {
      valueCallsReachBuiltins,
      catches: sourceFiles.some(readsCatchPayload),
      observesNewTarget,
      closuresBindReceivers,
      closuresReadArgumentsEntry,
    },
    absent: { ...absent, ambientThisMayBeGlobal },
  };
}

/**
 * (#7773) No source can replace the global `Symbol` binding by a route the pristine-name proof does not see: none runs
 * dynamic code or spells a global-object alias. (#7713) A Script's own `this` is the global object too, so it may only
 * be the object of static member accesses (`ownThisEscapes`), whose writes of `Symbol` (`this.Symbol = …`) the
 * pristine proof counts. The file-wide census (`sourceMayWriteGlobalObject`) cannot answer this: it counts every
 * function's `this` as the global object, which a sloppy plain call makes it elsewhere, and so refuses acorn.
 * (#7737) A sloppy function's plain call binds the global object as `this` (`dynamicCurrentThis`). One run-time
 * condition keeps code from writing `Symbol` through the global object it receives that way; it must extend this
 * proof when it lifts. A member access on the Script global object aborts instead of looking the key up
 * (`builtins:findOwn`), so a sloppy function's `this[k] = …` never stores on it, and
 * an accessor it inherits (`Object.defineProperty(Object.prototype, "x", { get })`, then `this.x`) never runs with
 * it as receiver.
 */
function programIsolatesSymbol(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  sourceGoal: SourceGoalPlan,
): boolean {
  const ambient = makeIrAmbientBindingPredicate(checker, "no-user");
  const isGlobalAlias = (node: ts.Node): boolean =>
    ts.isIdentifier(node) &&
    GLOBAL_ALIASES.has(node.text) &&
    (checker.getSymbolAtLocation(node) === undefined || ambient(node));
  const usesGlobalAlias = (root: ts.Node): boolean => {
    const pending: ts.Node[] = [root];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (isGlobalAlias(node)) return true;
      ts.forEachChild(node, (child) => void pending.push(child));
    }
    return false;
  };
  return sourceFiles.every(
    (file) =>
      !sourceRunsDynamicCode(file) &&
      !usesGlobalAlias(file) &&
      (sourceGoal(file) === "module" || !ownThisEscapes(file, GLOBAL_ALIASES)),
  );
}

/**
 * One pass over every non-arrow function-like. (#7354 C2) `closuresBindReceivers`: some function expression or (#7840)
 * class member, which only the dispatcher calls, binds its own `this` from the dispatcher's receiver
 * (`ambientThisStrict`, defined only where functions are values). (#7363 A4) `ambientThisMayBeGlobal`: some
 * function that is not known strict reads its ambient `this` and lets it escape. That one is judged from the code's
 * own strictness, whether or not functions are values: a sloppy plain call gives the global object too (#7737).
 * (#7844) `observesNewTarget`: some callable takes [[Construct]]'s record as its new.target: a class, whose [[Call]]
 * throws without it, or a function that reads it (`isNewTargetObserver`).
 * (#7737) `coercesReceiver`: some sloppy function binds its receiver, so `dyn.current_this` can produce the global
 * object or a primitive wrapper.
 */
function receiverBindings(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  codeStrictness: CodeStrictness,
  code: LiteralDynamicCodeSites,
): {
  readonly closuresBindReceivers: boolean;
  readonly closuresReadArgumentsEntry: boolean;
  readonly ambientThisMayBeGlobal: boolean;
  readonly observesNewTarget: boolean;
  readonly coercesReceiver: boolean;
} {
  const receiverFreeEval = new Set([...(code.syntaxErrorEvalSites ?? []), ...(code.privateEvalSites?.keys() ?? [])]);
  const checksEval =
    (code.completionSources?.size ?? 0) > 0 ||
    (literalEvalSites(code).length > 0 &&
      mayWriteGlobalKey(checker, sourceFiles, "eval", literalDynamicCodeCallees(code)));
  let closuresBindReceivers = false;
  let closuresReadArgumentsEntry = false;
  let observesNewTarget = false;
  let ambientThisMayBeGlobal = false;
  let coercesReceiver = false;
  const visit = (node: ts.Node): void => {
    observesNewTarget ||= isClassDefinition(node) || isNewTargetObserver(node);
    if (
      checksEval &&
      !isLibrarySource(node.getSourceFile()) &&
      ts.isIdentifier(node) &&
      GLOBAL_ALIASES.has(node.text) &&
      !isNonReferenceName(node)
    )
      ambientThisMayBeGlobal ||= receiverValueEscapes(node, GLOBAL_ALIASES);
    // (#8383) A rest parameter's Array is made of the entry's count and extras, an arrow's too.
    closuresReadArgumentsEntry ||= ts.isParameter(node) && node.dotDotDotToken !== undefined;
    if (isReceiverBindingFunction(node)) {
      const { functionCodeStrict, ambientThisStrict } = codeStrictness(node);
      closuresReadArgumentsEntry ||=
        readsOwnArgumentsEntry(node) || materializesStableArguments(node, functionCodeStrict !== undefined);
      coercesReceiver ||= ambientThisStrict === false;
      closuresBindReceivers ||=
        (ts.isFunctionExpression(node) || isClassMemberDeclaration(node)) && ambientThisStrict !== undefined;
      ambientThisMayBeGlobal ||=
        functionCodeStrict !== true &&
        readsAmbientThisGlobal(node) &&
        ownThisEscapes(node, GLOBAL_ALIASES, receiverFreeEval, code.evalCalls);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sourceFiles) {
    ambientThisMayBeGlobal ||= checksEval && !ts.isExternalModule(file) && scriptThisEscapes(file, GLOBAL_ALIASES);
    visit(file);
  }
  return {
    closuresBindReceivers,
    closuresReadArgumentsEntry,
    ambientThisMayBeGlobal,
    observesNewTarget,
    coercesReceiver,
  };
}
