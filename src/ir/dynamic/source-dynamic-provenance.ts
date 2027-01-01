// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 H) Where the checker's type of an expression is not its IR type on the native dynamic lane.
 *
 * A top-level `var` without a proven typed home lives in the dynamic carrier whatever the checker infers for it
 * (`var z = 3` read by a hoisted function holds `undefined` first), and its value stays the dynamic value
 * through everything that passes it on unchanged: a local it initialises, a function result it is returned as,
 * a call of that function, another such `var` it is stored in. Every rule that fixes an IR type from the
 * checker asks here first: the `var` home (a typed home also needs every stored value typed), the
 * unannotated result contract, and the implicit-flow rule.
 *
 * The analysis is fail-closed: an expression kind or a binding kind it does not model may be the dynamic value,
 * so its answer is never less dynamic than the IR's, only more (a typed value the carrier boxes). (#7687) The one
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): only a value that from-ast is known to
 * lower as the dynamic value (`in-function`) does, because a local widened on a guess is boxed where from-ast lowers
 * its stores typed, while one left typed only lets from-ast refuse a mismatched store by name.
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned, (#8633) the plan of a member read on what the object's literal stores), so they are answered together
 * (`leastFixpoint`): bindings that only store each other's numbers (`t = a + b; a = b; b = t`, `v = { x: x + 1 };
 * x = v.x`), and functions that only return each other's, are typed, and a dynamic value that enters such a cycle
 * anywhere widens all of it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  prepareOrdinaryObjectAccessResolver,
  type OrdinaryObjectAccess,
} from "../../frontend/builtins/prepare-ordinary-object-access.js";
import { ts } from "../../ts-api.js";
import { isTypedArrayFamily, realmConstructorId, realmObjectOf } from "../program/builtin-prototype-keys.js";
import { aliasedSymbolAt } from "../../shared/aliased-symbol.js";
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { isHoistedVar } from "../functions/function-hoisting.js";
import { lazyCallsInSight } from "../functions/calls-in-sight.js";
import { hasCountedArguments, hasSpreadArgument } from "../functions/counted-arguments.js";
import { someReturnedValue } from "../../shared/function-returns.js";
import {
  callReadsBinding,
  initializedVariables,
  preparedOtherWrites,
  scriptVarWrites,
} from "../modules/module-binding-script-var.js";
import { sourceMayPatchPrototype, sourceNamesReflectiveRoute } from "../../shared/intrinsic-prototype-writes.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding, storeRetypes } from "../modules/heterogeneous-module-bindings.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { isToNumericBinary, isToNumericPrefixOperator } from "../analysis/operand-admissibility.js";
import { stringMemberReadLowerable } from "../capability.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import type { SealedFacts } from "../classes/sealed-facts.js";
import { irOwnedScriptVarHome } from "../modules/module-binding-script-var-home.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { isModuleInitGlobalDeclaration, moduleBindingLexicalFlags } from "../modules/module-init-vars.js";
import {
  bigIntOperandOption,
  type IrModuleBindingDeclaration,
  type IrModuleBindingResolverOptions,
  type IrScriptVarHome,
} from "../modules/module-bindings.js";
import { answersRealmNumber, realmConstantRead, type RealmGlobals, realmMathPlan } from "../realm/realm-static-call.js";
import { bigIntValues } from "./bigint-values.js";
import { numberFunctions, type IsNumberFunction } from "./number-functions.js";
import {
  createdWith,
  isUnannotated,
  type LocalDeclaration,
  type SourceDynamicLocals,
  sourceDynamicLocals,
} from "./source-dynamic-locals.js";
import { loweringTrace } from "../lowering/lowering-trace.js";
import {
  arrayIterationIsRealms,
  memberIsRealms,
  type OwnCode,
  stringMethodRoutes,
} from "../realm/pristine-prototypes.js";
import { typedNumbers } from "./proven-numbers.js";
import { remembered } from "./remembered-answers.js";
import { sourceNumberVectors, type SourceNumberVectors } from "./source-number-vectors.js";
import { vectorNumberStaysDynamic } from "./vector-number-uses.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";

type Carries = (expression: ts.Expression) => boolean;
/**
 * What a walk asks of a value: whether it may be the dynamic value. `"may-carry"` answers from the whole program,
 * fail-closed. `"in-function"` answers what from-ast is known to lower as the dynamic value: the checker types it
 * `any`; it reads a dynamic parameter ((#8049) a closure's too), a local the locals' fixpoint widens or (#8856) a
 * module-init global in its dynamic home; it is the ambient `this` or a member of such a value; (#8049) it is the
 * realm's value (`isRealmValue`); or (#8856) it is what the dispatcher answers (`dispatcherResult`) or a call of the
 * program's own code whose contract is dynamic (`resultCarries`). Any other value from-ast may lower typed: it is not
 * the dynamic value here. (#8668) Both questions first ask whether from-ast lowers the value to a typed one whatever
 * it reads (`answersTyped`). (#8378) In a program that holds BigInts `in-function` asks the program of a numeric
 * operator's operands and a member too: from-ast emits the operator by the program's answer.
 */
type Question = "may-carry" | "in-function";

/** (#8624) What the sources leave of the realm's string methods, and (#9598) of its iteration of arrays. */
interface PristineRealm {
  /** No code of the program changes how an array is iterated. */
  readonly arrayIterationIsRealms: boolean;
  /** No code of the program changes `String.prototype`. */
  readonly stringMethodsArePristine: boolean;
  /** No object of the program has a member of this name but the ones the realm made. */
  readonly memberIsRealms: (name: string) => boolean;
}

function pristineRealm(
  sourceFiles: readonly ts.SourceFile[],
  isNumber: (key: ts.Expression) => boolean,
  dynamicCarrier: boolean,
  own: OwnCode,
): PristineRealm {
  const stringMethodsArePristine = (): boolean => {
    const routes = stringMethodRoutes(sourceFiles, isNumber, own);
    loweringTrace.changesStringMethods(routes);
    return routes.length === 0;
  };
  return {
    // One array can have an iterator of its own, also beside a frozen prototype.
    arrayIterationIsRealms: dynamicCarrier && arrayIterationIsRealms(sourceFiles, isNumber),
    stringMethodsArePristine: dynamicCarrier && stringMethodsArePristine(),
    memberIsRealms: remembered((name) => memberIsRealms(name, sourceFiles, isNumber)),
  };
}

export interface SourceDynamicProvenance extends OrdinaryObjectAccess {
  readonly pristineRealm: () => PristineRealm;
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">> &
    Pick<IrModuleBindingResolverOptions, "repeatedGlobals">;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** from-ast is known to lower `expression` as the dynamic value. */
  readonly lowersDynamic: Carries;
  /** (#8378) The resolver's `mayBeBigInt`, for a program that holds BigInts. */
  readonly mayBeBigInt?: Carries;
  /** (#8378) The resolver's `mayAnswerBigInt`, for a program that holds BigInts. */
  readonly mayAnswerBigInt?: (left: ts.Expression, right: ts.Expression) => boolean;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: LocalDeclaration) => boolean;
  /** (#9382) The resolver's `localStoresOther`. */
  readonly localStoresOther: SourceDynamicLocals["storesOther"];
  /** (#10144) The resolver's `localHoldsLateNumbers`. */
  readonly localHoldsLateNumbers: SourceDynamicLocals["holdsLateNumbers"];
  /** (#8369) The program's number vectors: the array literals the realm does not own. */
  readonly numberVectors: SourceNumberVectors;
  /** (#8369) The resolver's question about a number out of one (`vector-number-uses.ts`). */
  readonly vectorNumberStaysDynamic: (expression: ts.Expression) => boolean;
  /** (#9660) A function that only calculates. */
  readonly isNumberFunction: IsNumberFunction;
}

/**
 * The provenance of the program `sourceFiles`, over its `startupSources` (see `irOwnedScriptVarHome`); the
 * realm's globals and conversions are asked over every source. Without a `dynamicCarrier` on the lane no `var` gets the
 * dynamic home. `resultIsDynamic` is the unannotated-result contract, which asks `carries` of each returned value;
 * `parameterIsDynamic` the parameter contract; `closureIsDynamic` whether a closure has the all-dynamic signature.
 * (#8378) `holdsBigInts`: the program holds the realm's BigInt family, so a ToNumeric operator of a dynamic operand may
 * answer a BigInt.
 */
export function sourceDynamicProvenance(...program: DynamicProgram): SourceDynamicProvenance {
  // (#8369) An array is a number vector if nothing dynamic is stored in it, and what is read out of it is typed only
  // then. So a provenance of its own proves the vectors, all in one fixpoint; for the program's they are given.
  const { numberVectors } = provenanceWith(undefined, ...program);
  return provenanceWith(numberVectors, ...program);
}

/** The realm's globals, and which direct calls of its conversions answer a typed value. */
type RealmCalls = RealmGlobals & {
  readonly preparedTypedConversionCall: (call: ts.CallExpression) => boolean;
};

interface ProgramKnowledge extends OwnCode {
  readonly checker: ts.TypeChecker;
  readonly oracle?: TypeOracle;
  readonly sealedFacts?: Pick<SealedFacts, "holdsScalar" | "literals" | "arrays">;
  readonly tableMemory?: SealedFacts["tableMemory"];
  /** The native async family resumes each frame with the value's own type. */
  readonly awaitsTyped?: boolean;
  /** `RealmNeeds.isDeadCode`. */
  readonly isDeadCode?: (node: ts.Node) => boolean;
  /** `ProgramObjectFacts.isPlaceKey`. */
  readonly isPlaceKey?: (key: ts.Expression) => boolean;
}

type DynamicProgram = Parameters<typeof provenanceWith> extends [unknown, ...infer Program] ? Program : never;

const isString = (checker: ts.TypeChecker, expression: ts.Expression): boolean =>
  (checker.getTypeAtLocation(expression).flags & ts.TypeFlags.StringLike) !== 0;

/** Which keys name no member that leads to a prototype. The flow has no types in code that nothing runs. */
const harmlessKeys =
  (isTypedNumber: Carries, isHarmless: (key: ts.Expression) => boolean) =>
  (key: ts.Expression): boolean =>
    isHarmless(key) || isTypedNumber(key);

function provenanceWith(
  provenVectors: SourceNumberVectors | undefined,
  {
    checker,
    oracle,
    sealedFacts,
    tableMemory,
    awaitsTyped,
    isDeadCode = () => false,
    isPlaceKey = () => false,
    ...own
  }: ProgramKnowledge,
  sourceFiles: readonly ts.SourceFile[],
  startupSources: readonly ts.SourceFile[],
  globals: RealmCalls,
  dynamicCarrier: boolean,
  moduleExports: Pick<ModuleExports, "mayBeReadEarly">,
  entrySource: ts.SourceFile | undefined,
  readsScriptVarProperty: ((node: ts.Identifier) => boolean) | undefined,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean,
  closureIsDynamic: (closure: ts.SignatureDeclaration | ts.JSDocSignature) => boolean,
  holdsBigInts: boolean,
): SourceDynamicProvenance {
  const typeOracle = oracle ?? checkerOracleOf(checker);
  const any = checker.getAnyType();
  const { isPristineGlobal: pristine, foldsBuiltinMember, preparedTypedConversionCall } = globals;
  const { isBigIntOperand } = bigIntOperandOption(checker);
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything, which a store answered in its function does not count. (#8113) An assignment
  // pattern or a for-of head stores the dynamic value it reads, also out of a literal source; (#8135) so does a store
  // through an object environment (`lowering/object-environment.ts`).
  const alwaysCarries = ({ target }: IdentifierWrite): boolean =>
    isAssignedByPatternOrForOfHead(target) || isInWithBody(target);
  const storeCarries = (write: IdentifierWrite, question: Question): boolean =>
    alwaysCarries(write) ||
    (write.kind === "value" ? walk(write.expr, question) : question === "may-carry" && write.kind !== "numeric");
  // A store the write list does not show: a later assignment of another JavaScript type retypes the binding (the
  // resolver's own verdict, asked of its oracle), and (#7372 2a-3) an Annex B block function of the name stores a
  // function object.
  const storesAnotherType = (declaration: ts.VariableDeclaration): boolean =>
    heterogeneousAssignmentRetypesModuleBinding(oracle ?? checker, declaration) ||
    (ts.isIdentifier(declaration.name) &&
      annexBWritesScriptBinding(declaration.getSourceFile(), declaration.name.text));
  // Every store, the declaration's own included. Fail-closed: without a write list (`with`, direct `eval`) anything
  // may be stored.
  const storesCarry = (declaration: ts.VariableDeclaration): boolean => {
    const lexical = moduleBindingLexicalFlags(declaration);
    if (lexical === 0)
      return (
        storesAnotherType(declaration) ||
        (scriptVarWrites(checker, declaration)?.some((write) => storeCarries(write, "may-carry")) ?? true)
      );
    // The initializer of a `let` or `const` is none of its writes. (#8466) A write to a `const` throws and stores
    // nothing. `with` and direct `eval` refuse at their own site, so they do not cost a binding of numbers its typed
    // global.
    const { initializer, name } = declaration;
    if (initializer !== undefined && walk(initializer, "may-carry")) return true;
    if ((lexical & ts.NodeFlags.Const) !== 0) return false;
    return (
      storesAnotherType(declaration) ||
      !ts.isIdentifier(name) ||
      (preparedOtherWrites(checker, name)?.some((write) => storeCarries(write, "may-carry")) ?? true)
    );
  };
  const classify = irOwnedScriptVarHome(
    checker,
    startupSources,
    moduleExports,
    dynamicCarrier ? storesCarry : undefined,
    sealedFacts?.holdsScalar,
  );
  const solved = leastFixpointOfQuestions();
  const locals = sourceDynamicLocals(
    checker,
    dynamicCarrier,
    solved,
    (initializer) => walk(initializer, "in-function"),
    (write) => storeCarries(write, "in-function"),
    (first, write) => storeRetypes(oracle ?? checker, first, write),
  );
  /**
   * What a declaration holds, or a function answers, may be the dynamic value. from-ast is the authority on a local's
   * first value: an unannotated local it does not widen holds the dynamic value exactly when that value may be it; one
   * without an initializer (a catch binding too) starts as `undefined`, (#10144) which a read may find or not.
   */
  const mayCarry = solved((declaration: IrModuleBindingDeclaration | ts.FunctionDeclaration): boolean => {
    if (ts.isFunctionDeclaration(declaration)) return resultIsDynamic(declaration, carries);
    if (!isLocal(declaration)) return classify(declaration) === "dynamic";
    if (!isUnannotated(declaration)) return false;
    const initializer = createdWith(declaration);
    if (initializer === undefined) return !locals.holdsLateNumbers(declaration);
    return locals.widened(declaration) || walk(initializer, "may-carry");
  });
  // The resolver's question, never asked inside the fixpoint: every answer it rests on is settled.
  const bindingHome = remembered((declaration: IrModuleBindingDeclaration) => classify(declaration));

  const bindingCarries = (node: ts.Identifier, question: Question): boolean => {
    if (readsScriptVarProperty?.(node)) return true;
    // A pristine built-in read as a value is the realm's, though its lib type names no carrier: `new` of an alias or a
    // conditional choice of a TypedArray constructor gets its arguments through the dispatcher.
    if (dynamicCarrier && namesRealmObject(node) && pristine(node)) return true;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    // A name without a declaration (`arguments`, an absent global) is the dynamic value, on both questions.
    if (declaration === undefined) return true;
    // An untyped or `any` parameter is checker `any` (above); a syntactically annotated one is typed by its
    // annotation, and the flow rule checks every argument against it. (#7354 W2) A JSDoc-tagged one is not: the
    // parameter contract says whether it holds the dynamic value, (#8049) a closure's as a declaration's.
    if (ts.isParameter(declaration)) return parameterIsDynamic(declaration.parent, declaration);
    const isLocalLeaf = ts.isBindingElement(declaration) && isLocal(declaration);
    if (!ts.isVariableDeclaration(declaration) && !isLocalLeaf) return true;
    if (question === "may-carry" && isRealmObject(checker, declaration)) return true;
    // A module-init global holds the dynamic value where the classifier gives it the dynamic home: a `var`, (#8433) a
    // `let` or `const`, (#7372) a `var` nested in top-level code. Any other variable is a local.
    return question === "in-function" && isLocal(declaration) ? locals.carries(declaration) : mayCarry(declaration);
  };
  /**
   * The result contract of the function `call` calls: a direct call's, by what the declaration returns, or (#8378) a
   * closure's (a nested declaration, a function value), by its signature. `undefined` for a member and for a callee
   * no source of the program declares.
   */
  const resultCarries = (call: ts.CallExpression): boolean | undefined => {
    const callee = sourceFunctionCallee(checker, call);
    if (callee !== undefined) return mayCarry(callee);
    if (isMember(skipOuterExpressions(call.expression))) return undefined;
    const closure = checker.getResolvedSignature(call)?.declaration;
    if (closure === undefined || closure.getSourceFile().isDeclarationFile) return undefined;
    // A top-level declaration that is not the callee is called through its binding, whose value may be another function.
    return isTopLevelFunction(closure) || closureIsDynamic(closure);
  };
  // (#8049) What the dispatcher answers: a member of a receiver that may be the dynamic value, (#8856) what `new` makes,
  // a tagged template, and the result of a call that from-ast does not lower to a call of typed code.
  const dispatcherResult = (node: ts.Expression): boolean => {
    if (ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) return true;
    if (ts.isCallExpression(node)) return callsDispatcher(node);
    return isMember(node) && walk(node.expression, "in-function");
  };
  // Of the calls `resultCarries` does not answer: a call of a built-in method, which the dispatcher answers whatever
  // the checker types it (`Object.keys(o)`, `s.indexOf(…)` on a string, annotated or not), so any method call but one
  // on an annotated receiver that is no string, (#8532) one with a spread argument, and (#8856) any other call.
  const callsDispatcher = (call: ts.CallExpression): boolean => {
    if (hasSpreadArgument(call)) return true;
    const callee = skipOuterExpressions(call.expression);
    if (!isMember(callee)) return true;
    const receiver = skipOuterExpressions(callee.expression);
    return isString(checker, receiver) || !isAnnotatedBinding(receiver);
  };
  const isAnnotatedBinding = (receiver: ts.Expression): boolean => {
    if (!ts.isIdentifier(receiver) || pristine(receiver)) return false;
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    return (
      declaration !== undefined &&
      (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) &&
      syntacticAnnotation(declaration) !== undefined
    );
  };
  // (#8668) A value from-ast lowers to a typed one whatever it reads: a call of the unchanged `Math`, whose intrinsic
  // converts its arguments, (#9408) of a realm conversion (`Number(v)`, `String(v)`), (#7350 B3a) a constant a realm
  // constructor holds (`Number.MAX_VALUE`), the length of a typed string, and a member read planned to unbox a number.
  const answersTyped = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node))
      return answersRealmNumber(node, foldsBuiltinMember) || preparedTypedConversionCall(node);
    if (!ts.isPropertyAccessExpression(node)) return false;
    if (realmConstantRead(node, pristine) !== undefined) return true;
    if (stringMemberReadLowerable(node.name.text) && isTypedString(node.expression)) return true;
    return !readsNoNumber(node);
  };
  // Asked for "no number", because a "yes" of the fixpoint must stand for the dynamic value: a read met again while it is
  // being answered counts as a number.
  const readsNoNumber = solved((read: ts.PropertyAccessExpression): boolean => {
    const result = objectAccess.preparedOrdinaryPropertyRead(read)?.resultType;
    return result?.kind !== "val" || result.val.kind !== "f64";
  });
  const isTypedString = (node: ts.Expression): boolean => isString(checker, node) && !walk(node, "may-carry");
  // (#8378) Whether an operand may be a BigInt: the dynamic value may, whatever number the checker infers (`a * b` of
  // untyped operands is one to it), unless a library declares it a number or (#9179) the program shows that it is none.
  const keepsMethods = holdsBigInts && !sourceFiles.some(mayReplaceMethod);
  const mayBeBigInt = (operand: ts.Expression): boolean =>
    holdsBigInts &&
    mayMakeBigInt(operand) &&
    !libraryNumber(checker, globals, skipOuterExpressions(operand), carries, keepsMethods) &&
    valueCarries(operand, "may-carry");
  // Whether a numeric operator over these operands may answer a BigInt. Over a BigInt and a Number it throws, which
  // counts where the checker sees the BigInt. from-ast emits the operator by the same answer.
  const mayAnswerBigInt = (left: ts.Expression, right: ts.Expression): boolean =>
    (mayBeBigInt(left) && mayBeBigInt(right)) || isBigIntOperand(left) || isBigIntOperand(right);
  // The checker types the value `any` or (#8349) with a BigInt member: a BigInt has no representation but the carrier.
  const typedDynamic = (node: ts.Expression): boolean =>
    checker.getTypeAtLocation(node) === any || isBigIntOperand(node);
  const walk = (expression: ts.Expression, question: Question): boolean =>
    staysDynamic(expression) || valueCarries(expression, question);
  /** The value may be the dynamic value for a user that takes a number out of a number vector typed. */
  const valueCarries = (expression: ts.Expression, question: Question): boolean => {
    const node = skipOuterExpressions(expression);
    // An `=` or `,` evaluates to its right operand, even where the checker types an assignment declaration by its left.
    if (yieldsRight(node)) return walk(node.right, question);
    const known = numberVectors.isDynamic(node);
    if (known !== undefined) return known;
    // Object literals and yield both reach the may-carry default. Asking TypeScript
    // for a computed generator method's contextual type can recurse through
    // the yield in its key back into the same object literal.
    if (question === "may-carry" && (ts.isObjectLiteralExpression(node) || ts.isYieldExpression(node))) return true;
    // Asked before the node's type: the checker types a nested operator by typing everything below it again.
    if (yieldsOperandOrSum(node)) return walk(node.left, question) || walk(node.right, question);
    if (ts.isBinaryExpression(node)) return operatorCarries(node);
    // (#8587) Whatever the checker types it: a chain is lowered over dynamic values.
    if (typedDynamic(node) || ts.isOptionalChain(node)) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return walk(node.whenTrue, question) || walk(node.whenFalse, question);
    if (answersTyped(node)) return false;
    if (ts.isPrefixUnaryExpression(node)) return isToNumericPrefixOperator(node.operator) && mayBeBigInt(node.operand);
    if (ts.isPostfixUnaryExpression(node)) return mayBeBigInt(node.operand);
    const result = ts.isCallExpression(node) ? resultCarries(node) : undefined;
    if (result !== undefined) return result;
    // (#8492) An object literal is the dynamic value, (#9109) `this` is, and what a coroutine is resumed with.
    if (question === "in-function")
      return (
        ts.isObjectLiteralExpression(node) ||
        (!awaitsTyped && (ts.isAwaitExpression(node) || ts.isYieldExpression(node))) ||
        isRealmValue(node) ||
        node.kind === ts.SyntaxKind.ThisKeyword ||
        dispatcherResult(node) ||
        ((ts.isCallExpression(node) || isMember(node)) && mayBeBigInt(node))
      );
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals. Every other kind (members, calls of anything but a source
      // function, array literals, closures, templates with a value in them, `this`, `void`) is not modelled yet and may
      // be the dynamic value.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.DeleteExpression:
        return false;
      default:
        return true;
    }
  };
  // (#8378) A numeric operator answers a BigInt where its operands may be one; any other operator's answer is what the
  // checker types it.
  const operatorCarries = (node: ts.BinaryExpression): boolean =>
    isToNumericBinary(node) ? mayAnswerBigInt(node.left, node.right) : typedDynamic(node);
  const carries: Carries = (expression) => walk(expression, "may-carry");
  const isHarmlessKey = harmlessKeys(typedNumbers(typeOracle, carries), (key) => isDeadCode(key) || isPlaceKey(key));
  const otherWrites = (name: ts.Identifier): readonly IdentifierWrite[] | undefined => {
    const writes = preparedOtherWrites(checker, name);
    return writes?.some(alwaysCarries) ? undefined : writes;
  };
  const mayMakeBigInt = bigIntValues({ oracle: typeOracle, otherWrites, solved });
  const numberVectors =
    provenVectors ??
    sourceNumberVectors(
      dynamicCarrier
        ? {
            sourceFiles,
            oracle: typeOracle,
            solved,
            carries: (expression) => valueCarries(expression, "may-carry"),
            otherWrites,
            structMemory: tableMemory ?? ((array) => sealedFacts?.arrays.memoryOf(array)),
            visitsProvenArray: (call) => sealedFacts?.arrays.calls.has(call) === true,
            calls: lazyCallsInSight(checker, sourceFiles, entrySource),
            isDeadCode,
            isHarmlessKey,
            isHoisted: (declaration) => isHoistedVar(declaration, checker),
            isInitializedAtTop: initializedVariables(checker, sourceFiles, moduleExports),
            isPristineGlobal: pristine,
            convertsArguments: (call) => realmMathPlan(call, foldsBuiltinMember) !== undefined,
          }
        : undefined,
    );
  const staysDynamic = vectorNumberStaysDynamic({
    oracle: typeOracle,
    vectors: numberVectors,
    // While the vectors are being proven, an array counts as one that may still turn out to be a realm array: its
    // numbers then are the dynamic value either way.
    readsNumber: provenVectors?.readsNumber ?? numberVectors.mayReadNumber,
    otherWrites,
    calleeOf: (call) => sourceFunctionCallee(checker, call),
    parameterIsDynamic,
    isTypedGlobal: (declaration) =>
      isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads") && !mayCarry(declaration),
  });
  const localNeedsDynamicCarrier = (declaration: LocalDeclaration): boolean =>
    isLocal(declaration) && locals.widened(declaration);
  const objectAccess = prepareOrdinaryObjectAccessResolver(checker, sourceFiles, {
    carries,
    returnsDynamic: (getter) => someReturnedValue(getter.body!, carries),
    needsDynamicCarrier: localNeedsDynamicCarrier,
    realmOwnsLiterals: dynamicCarrier,
    isNumberVector: numberVectors.isVector,
    isStruct: (literal) => sealedFacts?.literals.has(literal) === true,
  });
  return {
    bindingHomes: { scriptVarHome: bindingHome, lexicalHome: bindingHome },
    carries,
    ...(holdsBigInts && { mayBeBigInt, mayAnswerBigInt }),
    lowersDynamic: (expression) => walk(expression, "in-function"),
    numberVectors,
    vectorNumberStaysDynamic: staysDynamic,
    pristineRealm: () => pristineRealm(sourceFiles, isHarmlessKey, dynamicCarrier, own),
    localNeedsDynamicCarrier,
    localStoresOther: locals.storesOther,
    localHoldsLateNumbers: (declaration) => isLocal(declaration) && locals.holdsLateNumbers(declaration),
    isNumberFunction: programNumberFunctions(checker, typeOracle, foldsBuiltinMember, readsScriptVarProperty),
    ...objectAccess,
  };
}

/**
 * The source function declaration with a body that `call` calls directly, if any, (#8856) an imported one too: not one
 * whose call reads its binding (`callReadsBinding`), nor (L0c) a declaration inside a function, whose binding is the
 * carrier's cell, nor (#8532) one whose arguments are counted at run time.
 */
export function sourceFunctionCallee(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): ts.FunctionDeclaration | undefined {
  const callee = aliasedSymbolAt(checker, call.expression)?.valueDeclaration;
  return callee !== undefined &&
    isTopLevelFunction(callee) &&
    callee.body !== undefined &&
    hasCountedArguments(call) &&
    !callReadsBinding(checker, callee)
    ? callee
    : undefined;
}

/** (#9660) A name that is read off the global object may be another function by now (`readsProperty`). */
const programNumberFunctions = (
  checker: ts.TypeChecker,
  oracle: TypeOracle,
  foldsBuiltinMember: RealmGlobals["foldsBuiltinMember"],
  readsProperty: ((name: ts.Identifier) => boolean) | undefined,
): IsNumberFunction =>
  numberFunctions({
    oracle,
    foldsBuiltinMember,
    calleeOf: (call) =>
      ts.isIdentifier(call.expression) && !readsProperty?.(call.expression)
        ? sourceFunctionCallee(checker, call)
        : undefined,
  });

/**
 * (#8378) A member read or a call whose result a library file declares `number` (`s.length`, `Number(v)`). Not a member
 * of `Number` itself: the receiver is one to the checker only, and a BigInt's `valueOf` answers the BigInt. Nor a
 * member of a built-in object that the program may have replaced (`Math.abs = …`), nor one of a receiver that may be the
 * dynamic value: the checker takes `s` for a string from its default alone (`function f(s = "") { … s.length … }`).
 * Nor a method call of a string or an array in a program that may replace one of theirs (no `keepsMethods`).
 */
function libraryNumber(
  checker: ts.TypeChecker,
  globals: RealmGlobals,
  node: ts.Expression,
  carries: Carries,
  keepsMethods: boolean,
): boolean {
  const read = ts.isCallExpression(node) ? skipOuterExpressions(node.expression) : node;
  const receiver = isMember(read) ? skipOuterExpressions(read.expression) : undefined;
  const builtin = receiver !== undefined && ts.isIdentifier(receiver) && globals.isPristineGlobal(receiver);
  const replaced = builtin
    ? !globals.foldsBuiltinMember(receiver)
    : ts.isIdentifier(read) && !globals.isPristineGlobal(read);
  const declaration = ts.isCallExpression(node)
    ? checker.getResolvedSignature(node)?.declaration
    : isMember(node)
      ? checker.getSymbolAtLocation(node)?.valueDeclaration
      : undefined;
  return (
    !replaced &&
    declaration !== undefined &&
    declaration.getSourceFile().isDeclarationFile &&
    !(ts.isInterfaceDeclaration(declaration.parent) && declaration.parent.name.text === "Number") &&
    "type" in declaration &&
    (declaration.type as ts.TypeNode | undefined)?.kind === ts.SyntaxKind.NumberKeyword &&
    (builtin || receiver === undefined || ((keepsMethods || !ts.isCallExpression(node)) && !carries(receiver)))
  );
}

/**
 * (#9214) Whether `node`, a pristine global's name, reads a realm object as a value: a TypedArray constructor anywhere,
 * a plain object (`Math`, `JSON`) or another constructor but as a member's receiver or a callee, whose expression has a
 * rule of its own.
 */
function namesRealmObject(node: ts.Identifier): boolean {
  const family = realmConstructorId(node.text)?.family;
  if (isTypedArrayFamily(family)) return true;
  if (family === undefined && realmObjectOf(node.text) === undefined) return false;
  const { parent } = node;
  return !(isMember(parent) || ts.isCallExpression(parent) || ts.isNewExpression(parent)) || parent.expression !== node;
}

/** (#8378) Whether `file` may give strings or arrays another method, by `String.prototype` or a route that does not spell it. */
function mayReplaceMethod(file: ts.SourceFile): boolean {
  const patches = sourceMayPatchPrototype(file, "String") || sourceMayPatchPrototype(file, "Array");
  return patches || sourceNamesReflectiveRoute(file);
}

function isTopLevelFunction(declaration: ts.Node): declaration is ts.FunctionDeclaration {
  return ts.isFunctionDeclaration(declaration) && ts.isSourceFile(declaration.parent);
}

/** A variable of a function or a block, not a module-init global. */
function isLocal(declaration: IrModuleBindingDeclaration): declaration is LocalDeclaration {
  return !isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads");
}

/** (#9264) Whether `declaration` is a global that holds an object of the realm (`Map`), not a number (`NaN`). */
const isRealmObject = (checker: ts.TypeChecker, declaration: LocalDeclaration): boolean =>
  declaration.getSourceFile().isDeclarationFile &&
  (checker.getTypeAtLocation(declaration).flags & ts.TypeFlags.Object) !== 0;

function isMember(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/**
 * (#8049) An array literal (on this lane always the realm's, `preparedRealmLiteral`: its elements are read through the
 * realm) or a function value.
 */
function isRealmValue(node: ts.Expression): boolean {
  return (
    ts.isArrayLiteralExpression(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isClassExpression(node)
  );
}

/** The resolver's questions about what a value may be, which the provenance answers. */
export const valueFacts = ({
  localNeedsDynamicCarrier,
  localStoresOther,
  localHoldsLateNumbers,
  vectorNumberStaysDynamic,
  mayBeBigInt,
  mayAnswerBigInt,
}: SourceDynamicProvenance) => ({
  localNeedsDynamicCarrier,
  localStoresOther,
  localHoldsLateNumbers,
  vectorNumberStaysDynamic,
  mayBeBigInt,
  mayAnswerBigInt,
});
