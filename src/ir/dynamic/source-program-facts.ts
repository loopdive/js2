// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8606) What the compiler assumes about the whole program because it has read every source. A library compiled on its
 * own (#8374) cannot read its consumer, so the two must agree on these facts. The group a fact stands in says how.
 */
import type { LibraryRole } from "../program/prepared-contracts.js";
import { ts } from "../../ts-api.js";
import { NATIVE_WRAPPER_CONSTRUCTORS } from "../../runtime/contracts/native-realm-catalog.js";
import { isClassDefinition } from "../../shared/class-syntax.js";
import { isNewTargetObserver } from "../../shared/new-target-reads.js";
import { isNonReferenceName } from "../../shared/binding-writes.js";
import {
  isReceiverBindingFunction,
  ownThisEscapes,
  receiverValueEscapes,
  scriptThisEscapes,
  readsAmbientThisGlobal,
} from "../../shared/body-references-own-this.js";
import { sourceRunsDynamicCode } from "../../shared/intrinsic-prototype-writes.js";
import { materializesStableArguments, readsOwnArgumentsEntry } from "../analysis/ast-scope.js";
import { isClassMemberDeclaration } from "../classes/class-values.js";
import {
  literalDynamicCodeCallees,
  literalEvalSites,
  type LiteralDynamicCodeSites,
} from "../eval/literal-dynamic-code.js";
import type { CodeStrictness } from "../from-ast.js";
import type { SourceGoalPlan, TopLevelThisPlan } from "../functions/this-binding.js";
import { makeIrAmbientBindingPredicate } from "../modules/module-bindings.js";
import { programObjects, type ProgramLane } from "../objects/source-plain-objects.js";
import { callsBuiltinsThroughValues, type ProgramObjects } from "../program/dynamic-value-kinds.js";
import {
  foldsBuiltinMember,
  GLOBAL_ALIASES,
  mayWriteGlobalKey,
  pristineBuiltinGlobal,
} from "../realm/builtin-global-binding.js";
import { WHOLE_RUNTIME_OBJECTS } from "../program/whole-runtime-objects.js";
import type { RealmGlobals } from "../realm/realm-static-call.js";

interface ProgramFacts {
  /**
   * What the program's realm and objects hold: a consumer takes its library's. `ProgramObjects` also says what the
   * sources do that the realm cannot serve (`regexpUnbuiltMatchParts`, a `Symbol` it does not hold): there a consumer
   * answers for itself.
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
  /** (#7557) The realm's built-in caller exists. The dispatcher calls it as a source closure: it implies `held.functions`. */
  readonly builtinCaller: boolean;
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
  builtinCaller: true,
  catches: true,
  observesNewTarget: true,
  closuresBindReceivers: true,
  closuresReadArgumentsEntry: true,
};

interface ProgramAbsences {
  readonly globals: RealmGlobals;
  /** (#7773, #7713) The identifier is the primordial `Symbol` ({@link programIsolatesSymbol}). */
  readonly isolatedSymbolBinding: (node: ts.Identifier) => boolean;
}

/** The absences the script variables are planned from, before the rest of the facts. */
export function programAbsences(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  sourceGoal: SourceGoalPlan,
  functionObjects: boolean,
  libraryRole: LibraryRole | undefined,
): ProgramAbsences {
  const globals: RealmGlobals = {
    isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles),
    // (#8635) The library may have replaced a member, so a program on it reads each one when it runs.
    foldsBuiltinMember: libraryRole === "on-library" ? () => false : foldsBuiltinMember(checker, sourceFiles),
  };
  let isolated: boolean | undefined;
  return {
    globals,
    isolatedSymbolBinding: (node) =>
      functionObjects &&
      node.text === "Symbol" &&
      globals.isPristineGlobal(node) &&
      (isolated ??= programIsolatesSymbol(checker, sourceFiles, sourceGoal)),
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
    receiverFree: LiteralDynamicCodeSites["isolatedEvalOwners"],
  ): CodeStrictness =>
  (code) => {
    const functionCodeStrict = codeStrictness?.(code);
    return bindsThis &&
      functionCodeStrict !== undefined &&
      isReceiverBindingFunction(code) &&
      !receiverFree?.has(code) &&
      readsAmbientThisGlobal(code)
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
      held: { ...spelled, ...WHOLE_RUNTIME_OBJECTS },
      costs: WHOLE_RUNTIME_COSTS,
      absent: { ...absent, ambientThisMayBeGlobal: true },
    };
  const builtinCaller = functionObjects && callsBuiltinsThroughValues(spelled);
  const functions = spelled.functions || builtinCaller;
  const {
    coercesReceiver,
    ambientThisMayBeGlobal,
    observesNewTarget,
    closuresBindReceivers,
    closuresReadArgumentsEntry,
  } = receiverBindings(
    checker,
    sourceFiles,
    boundCodeStrictness(lane.codeStrictness, functionObjects && functions, literalCode.isolatedEvalOwners),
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
          wrappers: new Set(NATIVE_WRAPPER_CONSTRUCTORS),
          mayHoldStringObjects: true,
        }
      : { ...spelled, functions },
    costs: {
      builtinCaller,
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
    if (checksEval && ts.isIdentifier(node) && GLOBAL_ALIASES.has(node.text) && !isNonReferenceName(node))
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
        !code.isolatedEvalOwners?.has(node) &&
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

/**
 * `node` holds a `catch` clause whose binding reads the payload: a destructuring pattern, or the bound name anywhere
 * in the clause's block but as the operand of a rethrow (`throw e;` passes the payload on unread).
 */
function readsCatchPayload(node: ts.Node): boolean {
  if (ts.isCatchClause(node) && node.variableDeclaration && readsBinding(node.variableDeclaration.name, node.block))
    return true;
  return ts.forEachChild(node, readsCatchPayload) === true;
}

function readsBinding(name: ts.BindingName, block: ts.Block): boolean {
  if (!ts.isIdentifier(name)) return true;
  const named = (node: ts.Node): boolean => ts.isIdentifier(node) && node.text === name.text;
  const reads = (node: ts.Node): boolean =>
    !(ts.isThrowStatement(node) && named(node.expression)) && (named(node) || ts.forEachChild(node, reads) === true);
  return reads(block);
}
