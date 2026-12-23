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
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): that asks whether from-ast lowers the
 * value as the dynamic value (`in-function`), where a value not modelled is not, because a local widened on a guess is
 * boxed where from-ast lowers its stores typed, while one left typed only lets from-ast refuse a mismatched store by
 * name.
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned, (#8633) the plan of a member read on what the object's literal stores), so they are answered together
 * (`leastFixpoint`): bindings that only store each other's numbers (`t = a + b; a = b; b = t`, `v = { x: x + 1 };
 * x = v.x`), and functions that only return each other's, are typed, and a dynamic value that enters such a cycle
 * anywhere widens all of it.
 */
import { jsTagsOfFact, type TypeOracle } from "../../checker/oracle.js";
import {
  prepareOrdinaryObjectAccessResolver,
  type OrdinaryObjectAccess,
} from "../../frontend/builtins/prepare-ordinary-object-access.js";
import { ts } from "../../ts-api.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { isHoistedVar } from "../functions/function-hoisting.js";
import { someReturnedValue } from "../functions/function-returns.js";
import { isAmbientThis } from "../functions/this-binding.js";
import { callReadsBinding, preparedOtherWrites, scriptVarWrites } from "../modules/module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding, storeRetypes } from "../modules/heterogeneous-module-bindings.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { stringMemberReadLowerable } from "../capability.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import { irOwnedScriptVarHome } from "../modules/module-binding-script-var-home.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { isModuleInitGlobalDeclaration, moduleBindingLexicalFlags } from "../modules/module-init-vars.js";
import {
  bigIntOperandOption,
  type IrModuleBindingDeclaration,
  type IrModuleBindingResolverOptions,
  type IrScriptVarHome,
} from "../modules/module-bindings.js";
import { realmConstantRead, realmMathPlan, type RealmGlobals } from "../realm/realm-static-call.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
import { sourceNumberVectors, type SourceNumberVectors } from "./source-number-vectors.js";
import { vectorNumberStaysDynamic } from "./vector-number-uses.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";

type Carries = (expression: ts.Expression) => boolean;
/**
 * What a walk asks of a value: whether it may be the dynamic value. `"may-carry"` answers fail-closed. `"in-function"`
 * answers what from-ast lowers as the dynamic value, for a store or a read in a function: the checker types it `any`; it
 * reads a dynamic parameter ((#8049) a closure's too), a local the locals' fixpoint widens or (#8817) a global in the
 * dynamic home; it is a member of such a value, of the ambient `this` or (#8817) of the realm's own object; or (#8049) it
 * is the realm's value (`isRealmValue`), a method call's result on a receiver the checker's type does not describe
 * (`dispatcherResult`) or (#8817) the result of a function whose contract is dynamic (`calledFunctionCarries`). Any other
 * value from-ast may lower typed, so it is not the dynamic value here. (#8668) Both questions first ask whether from-ast
 * lowers the value to a number whatever it reads (`answersNumber`).
 */
type Question = "may-carry" | "in-function";

export interface SourceDynamicProvenance extends OrdinaryObjectAccess {
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">> &
    Pick<IrModuleBindingResolverOptions, "repeatedGlobals">;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** What the function of `expression` shows of its value is that from-ast lowers it as the dynamic value. */
  readonly lowersDynamic: Carries;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
  /** (#8369) The program's number vectors: the empty array literals the realm does not own. */
  readonly numberVectors: SourceNumberVectors;
  /** (#8369) The resolver's question about a number out of one (`vector-number-uses.ts`). */
  readonly vectorNumberStaysDynamic: (expression: ts.Expression) => boolean;
}

/**
 * The provenance of the program `sourceFiles`, over its `startupSources` (see `irOwnedScriptVarHome`); the
 * realm's globals are asked over every source. Without a `dynamicCarrier` on the lane no `var` gets the dynamic
 * home. `resultIsDynamic` is the unannotated-result contract, which asks `carries` of each returned value;
 * `parameterIsDynamic` the parameter contract.
 */
export function sourceDynamicProvenance(...program: DynamicProgram): SourceDynamicProvenance {
  // (#8369) An array is a number vector if nothing dynamic is stored in it, and what is read out of it is typed only
  // then. So a provenance of its own proves the vectors, all in one fixpoint; for the program's they are given.
  const { numberVectors } = provenanceWith(undefined, ...program);
  return provenanceWith(numberVectors, ...program);
}

type DynamicProgram = Parameters<typeof provenanceWith> extends [unknown, ...infer Program] ? Program : never;

function provenanceWith(
  provenVectors: SourceNumberVectors | undefined,
  { checker, oracle }: { readonly checker: ts.TypeChecker; readonly oracle?: TypeOracle },
  sourceFiles: readonly ts.SourceFile[],
  startupSources: readonly ts.SourceFile[],
  { isPristineGlobal: pristine, foldsBuiltinMember }: RealmGlobals,
  dynamicCarrier: boolean,
  moduleExports: Pick<ModuleExports, "initializesBeforeItsReaders" | "importsItself">,
  entrySource: ts.SourceFile | undefined,
  readsScriptVarProperty: ((node: ts.Identifier) => boolean) | undefined,
  resultIsDynamic: (declaration: ts.FunctionLikeDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean,
): SourceDynamicProvenance {
  const typeOracle = oracle ?? checkerOracleOf(checker);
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
  // Every store after the first value. Fail-closed: without a write list (`with`, direct `eval`) anything may be
  // stored. (#7372 2a-3) An Annex B block function of the name stores a function object. A later assignment of another
  // JavaScript type retypes the binding: the resolver's own verdict, asked of its oracle.
  const laterStoresCarry = (declaration: ts.VariableDeclaration): boolean =>
    heterogeneousAssignmentRetypesModuleBinding(oracle ?? checker, declaration) ||
    (ts.isIdentifier(declaration.name) &&
      annexBWritesScriptBinding(declaration.getSourceFile(), declaration.name.text)) ||
    (scriptVarWrites(checker, declaration)?.some((write) => storeCarries(write, "may-carry")) ?? true);
  // (#8466) A write to a `const` throws and stores nothing, so its first value is its only store.
  const storesCarry = (declaration: ts.VariableDeclaration): boolean =>
    (declaration.initializer !== undefined && walk(declaration.initializer, "may-carry")) ||
    ((moduleBindingLexicalFlags(declaration) & ts.NodeFlags.Const) === 0 && laterStoresCarry(declaration));
  const classify = irOwnedScriptVarHome(
    checker,
    startupSources,
    moduleExports,
    dynamicCarrier ? storesCarry : undefined,
    entrySource,
  );
  const solved = leastFixpointOfQuestions();
  const locals = sourceDynamicLocals(
    checker,
    dynamicCarrier,
    solved,
    (initializer) => walk(initializer, "in-function"),
    (write) => storeCarries(write, "in-function"),
    (initializer, write) => storeRetypes(oracle ?? checker, initializer, write),
  );
  /**
   * What a declaration holds, or a function answers, may be the dynamic value. from-ast is the authority on a local's
   * first value: an unannotated local it does not widen holds the dynamic value exactly when that value may be it; one
   * without an initializer (a catch binding too) starts as `undefined`.
   */
  const mayCarry = solved((declaration: IrModuleBindingDeclaration | ts.FunctionLikeDeclaration): boolean => {
    if (ts.isFunctionLike(declaration)) return resultIsDynamic(declaration, carries);
    if (!isLocal(declaration)) return classify(declaration) === "dynamic";
    return (
      syntacticAnnotation(declaration) === undefined &&
      (locals.widened(declaration) ||
        declaration.initializer === undefined ||
        walk(declaration.initializer, "may-carry"))
    );
  });
  const homes = new Map<IrModuleBindingDeclaration, IrScriptVarHome | undefined>();
  // The resolver's question, never asked inside the fixpoint: every answer it rests on is settled.
  const bindingHome = (declaration: IrModuleBindingDeclaration): IrScriptVarHome | undefined => {
    if (!homes.has(declaration)) homes.set(declaration, classify(declaration));
    return homes.get(declaration);
  };

  const bindingCarries = (node: ts.Identifier, question: Question): boolean => {
    if (readsScriptVarProperty?.(node)) return true;
    // A pristine TypedArray constructor is a realm function value. Preserve its carrier through local aliases
    // and conditional choices so new receives its arguments through the dispatcher, even with lib overloads.
    if (dynamicCarrier && realmConstructorId(node.text)?.family === "typedArray" && pristine(node)) return true;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    // A name without a declaration (`arguments`, an absent global) is the dynamic value, on both questions.
    if (declaration === undefined) return true;
    // An untyped or `any` parameter is checker `any` (above); a syntactically annotated one is typed by its
    // annotation, and the flow rule checks every argument against it. (#7354 W2) A JSDoc-tagged one is not: the
    // parameter contract says whether it holds the dynamic value, (#8049) a closure's as a declaration's.
    if (ts.isParameter(declaration)) return parameterIsDynamic(declaration.parent, declaration);
    if (!ts.isVariableDeclaration(declaration)) return true;
    // A module-init global's storage is a global, whose home the classifier names: only a `var` or (#7831) an
    // object-valued `let`/`const` of the program's startup source can have the dynamic home (any other lexical or
    // ambient global is typed by its declaration, and the resolver refuses a dynamic store into it). (#7372) So is a
    // `var` nested in top-level code. Any other variable is a local.
    return question === "in-function" && isLocal(declaration) ? locals.carries(declaration) : mayCarry(declaration);
  };
  const callCarries = (call: ts.CallExpression): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    return callee === undefined || mayCarry(callee);
  };
  // (#8817) What a call of anything but a member answers: a call through a rewritten binding the dispatcher's value, any other
  // what the called function's own contract says, also of an imported or a nested one.
  const calledFunctionCarries = (call: ts.CallExpression): boolean => {
    const callee = checker.getResolvedSignature(call)?.declaration;
    if (callee === undefined || !isFunctionWithBody(callee)) return false;
    return (ts.isFunctionDeclaration(callee) && callReadsBinding(checker, callee)) || mayCarry(callee);
  };
  // (#8049) What the dispatcher answers: (#8817) a member of the realm's own object, unless it folds (`answersNumber`), or
  // of a receiver that may be the dynamic value, and the result of any method call but a typed receiver's, which a
  // built-in method answers through the dispatcher whatever the checker types it (`s.substring(…)` on an inferred
  // string).
  const dispatcherResult = (
    node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    called: boolean,
  ): boolean => {
    const receiver = skipOuterExpressions(node.expression);
    if (ts.isIdentifier(receiver) && pristine(receiver)) return true;
    return called ? !annotatedBinding(receiver) : isAmbientThis(receiver) || walk(receiver, "in-function");
  };
  // A receiver the checker's type describes: a binding with a syntactic annotation.
  const annotatedBinding = (receiver: ts.Expression): boolean => {
    if (!ts.isIdentifier(receiver)) return false;
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    return (
      declaration !== undefined &&
      (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) &&
      syntacticAnnotation(declaration) !== undefined
    );
  };
  // (#8668) A value from-ast lowers to a number whatever it reads: a call of the unchanged `Math`, whose intrinsic
  // converts its arguments, (#7350 B3a) a constant a realm constructor holds (`Number.MAX_VALUE`), the length of a
  // typed string, and a member read planned to unbox a number.
  const answersNumber = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node)) return realmMathPlan(node, foldsBuiltinMember) !== undefined;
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
  const isOfSeveralTypes = (node: ts.Expression): boolean => jsTagsOfFact(typeOracle.typeFactOf(node)).size > 1;
  const isTypedString = (receiver: ts.Expression): boolean =>
    (checker.getTypeAtLocation(receiver).flags & ts.TypeFlags.StringLike) !== 0 && !walk(receiver, "may-carry");
  const walk = (expression: ts.Expression, question: Question): boolean =>
    staysDynamic(expression) || valueCarries(expression, question);
  /** The value may be the dynamic value for a user that takes a number out of a number vector typed. */
  const valueCarries = (expression: ts.Expression, question: Question): boolean => {
    const node = skipOuterExpressions(expression);
    // An `=` or `,` evaluates to its right operand, even where the checker types an assignment declaration by its left.
    if (yieldsRight(node)) return walk(node.right, question);
    if (numberVectors.isVector(node) || numberVectors.readsNumber(node)) return false;
    // Object literals and yield both reach the may-carry default. Asking TypeScript
    // for a computed generator method's contextual type can recurse through
    // the yield in its key back into the same object literal.
    if (question === "may-carry" && (ts.isObjectLiteralExpression(node) || ts.isYieldExpression(node))) return true;
    // (#8349) A value the checker types with a BigInt member is the carrier: a BigInt has no other representation,
    // whichever operator or binding answers it.
    // (#8817) The checker's error type counts as `any`: it stands for a member it does not find (`B.W = f; new B.W()`).
    if ((checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any) !== 0 || isBigIntOperand(node)) return true;
    // (#8587) Whatever the checker types it: a chain is lowered over dynamic values.
    if (ts.isOptionalChain(node)) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    // (#8817) A conditional whose arms are of several JavaScript types has no typed slot, whatever each arm is.
    if (ts.isConditionalExpression(node))
      return walk(node.whenTrue, question) || walk(node.whenFalse, question) || isOfSeveralTypes(node);
    if (ts.isBinaryExpression(node))
      return yieldsOperandOrSum(node) && (walk(node.left, question) || walk(node.right, question));
    if (answersNumber(node)) return false;
    // (#8492) An object literal is the dynamic value.
    if (question === "in-function") {
      if (isMember(node)) return dispatcherResult(node, false);
      if (!ts.isCallExpression(node)) return ts.isObjectLiteralExpression(node) || isRealmValue(node);
      const callee = skipOuterExpressions(node.expression);
      return isMember(callee) ? dispatcherResult(callee, true) : calledFunctionCarries(node);
    }
    if (ts.isCallExpression(node)) return callCarries(node);
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals, and the unary operators whose result is a number or a
      // Boolean whatever the operand (`-v`, `!v`, `++v`, (#8668) `v++`). Every other kind (members, calls of anything
      // but a source function, array literals, closures, templates with a value in them, `this`, `void`) is not
      // modelled yet and may be the dynamic value.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.PrefixUnaryExpression:
      case ts.SyntaxKind.PostfixUnaryExpression:
      case ts.SyntaxKind.DeleteExpression:
        return false;
      default:
        return true;
    }
  };
  const carries: Carries = (expression) => walk(expression, "may-carry");
  const otherWrites = (name: ts.Identifier): readonly IdentifierWrite[] | undefined => {
    const writes = preparedOtherWrites(checker, name);
    return writes?.some(alwaysCarries) ? undefined : writes;
  };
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
            isHoisted: (declaration) => isHoistedVar(declaration, checker),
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
    isPristineGlobal: pristine,
  });
  const localNeedsDynamicCarrier = (declaration: ts.VariableDeclaration): boolean =>
    isLocal(declaration) && locals.widened(declaration);
  const objectAccess = prepareOrdinaryObjectAccessResolver(checker, sourceFiles, {
    carries,
    returnsDynamic: (getter) => someReturnedValue(getter.body!, carries),
    needsDynamicCarrier: localNeedsDynamicCarrier,
    realmOwnsLiterals: dynamicCarrier,
    isNumberVector: numberVectors.isVector,
  });
  return {
    bindingHomes: { scriptVarHome: bindingHome, lexicalHome: bindingHome },
    carries,
    lowersDynamic: (expression) => walk(expression, "in-function"),
    numberVectors,
    vectorNumberStaysDynamic: staysDynamic,
    localNeedsDynamicCarrier,
    ...objectAccess,
  };
}

/**
 * The source function declaration with a body that `call` calls directly, if any: not one whose call reads its
 * binding (`callReadsBinding`), nor (L0c) a declaration inside a function, whose binding is the carrier's cell.
 */
export function sourceFunctionCallee(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): ts.FunctionDeclaration | undefined {
  const callee = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
  return callee !== undefined &&
    ts.isFunctionDeclaration(callee) &&
    ts.isSourceFile(callee.parent) &&
    callee.body !== undefined &&
    !callReadsBinding(checker, callee)
    ? callee
    : undefined;
}

/** A variable of a function or a block, not a module-init global. */
function isLocal(declaration: IrModuleBindingDeclaration): declaration is ts.VariableDeclaration {
  return ts.isVariableDeclaration(declaration) && !isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads");
}

function isFunctionWithBody(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return ts.isFunctionLike(node) && "body" in node && node.body !== undefined;
}

function isMember(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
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
