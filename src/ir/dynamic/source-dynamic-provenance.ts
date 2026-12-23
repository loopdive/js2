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
 * exception is what widens a function-level local (`source-dynamic-locals.ts`): that is answered from the local's
 * function alone (`in-function`), where a value only the program answers is not the dynamic value, because a local
 * widened on a guess is boxed where from-ast lowers its stores typed, while one left typed only lets from-ast refuse
 * a mismatched store by name.
 *
 * The questions are mutually recursive (a home depends on the values stored in it, a result on the values
 * returned). Each answer is computed once per program. A question met again while it is being answered counts
 * as dynamic, which only ever moves a value into the carrier, never out of it. The exceptions are a top-level `var`'s
 * own direct read inside the values it stores (`x = x + 1`: if every other value is typed, so is that one) and
 * the locals answered together (`source-dynamic-locals.ts`).
 */
import { checkerOracleOf, type TypeOracle } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { isHoistedVar } from "../functions/function-hoisting.js";
import { isAmbientThis } from "../functions/this-binding.js";
import {
  preparedBindingRewritten,
  preparedOtherWrites,
  scriptVarWrites,
} from "../modules/module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding } from "../modules/heterogeneous-module-bindings.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { irOwnedScriptVarHome } from "../modules/module-binding-script-var-home.js";
import { isModuleInitGlobalDeclaration } from "../modules/module-init-vars.js";
import type {
  IrModuleBindingDeclaration,
  IrModuleBindingResolverOptions,
  IrScriptVarHome,
} from "../modules/module-bindings.js";
import { realmConstantRead } from "../realm/realm-static-call.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
import { memberIsRealms, prototypesArePristine } from "../realm/pristine-prototypes.js";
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
 * fail-closed. `"in-function"` answers from the value's function alone: the checker types it `any`; it reads a
 * dynamic parameter ((#8049) a closure's too) or a local the locals' fixpoint widens; it is a member of such a value or
 * of the ambient `this`; or (#8049) it is the realm's value (`isRealmValue`) or a method call's result on a receiver
 * the checker's type does not describe (`dispatcherResult`). It asks no program-wide question (a top-level `var`'s
 * home, a function's result), and any other value from-ast may lower typed: neither is the dynamic value here. So a
 * local's answer depends on the locals of its function only.
 */
type Question = "may-carry" | "in-function";

export interface SourceDynamicProvenance {
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">>;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
  /** (#8369) The program's number vectors: the empty array literals the realm does not own. */
  readonly numberVectors: SourceNumberVectors;
  /** (#8369) The resolver's question about a number out of one (`vector-number-uses.ts`). */
  readonly vectorNumberStaysDynamic: (expression: ts.Expression) => boolean;
  /** (#8624) No code of the program changes `String.prototype`. */
  readonly stringMethodsArePristine: () => boolean;
  /** (#8624) No object of the program has a member of this name but the ones the realm made. */
  readonly memberIsRealms: (name: string) => boolean;
}

/**
 * The provenance of a program of `sourceFiles`, over its `startupSources` (see `irOwnedScriptVarHome`); `pristine` is
 * the program's `pristineBuiltinGlobal`, over every source. Without a `dynamicCarrier` on the lane no `var` gets the dynamic
 * home. `resultIsDynamic` is the unannotated-result contract, which asks `carries` of each returned value;
 * `parameterIsDynamic` the parameter contract.
 */
export function sourceDynamicProvenance(
  {
    checker,
    oracle,
    sourceFiles,
  }: { readonly checker: ts.TypeChecker; readonly oracle?: TypeOracle; readonly sourceFiles: readonly ts.SourceFile[] },
  startupSources: readonly ts.SourceFile[],
  pristine: (identifier: ts.Identifier) => boolean,
  dynamicCarrier: boolean,
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
  entrySource: ts.SourceFile | undefined,
  readsScriptVarProperty: ((node: ts.Identifier) => boolean) | undefined,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean,
): SourceDynamicProvenance {
  const typeOracle = oracle ?? checkerOracleOf(checker);
  const any = checker.getAnyType();
  const homes = new Map<IrModuleBindingDeclaration, IrScriptVarHome | undefined>();
  const results = new Map<ts.FunctionDeclaration, boolean>();
  // The top-level `var` whose own stores are being answered.
  let ownStores: ts.VariableDeclaration | undefined;
  const answeringOwnStores = <V>(declaration: ts.VariableDeclaration | undefined, answer: () => V): V => {
    const outer = ownStores;
    ownStores = declaration;
    try {
      return answer();
    } finally {
      ownStores = outer;
    }
  };
  const once = <K, V>(memo: Map<K, V>, key: K, pending: V, answer: () => V): V => {
    if (memo.has(key)) return memo.get(key)!;
    memo.set(key, pending);
    const value = answeringOwnStores(undefined, answer);
    memo.set(key, value);
    return value;
  };
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything, which a store answered in its function does not count. (#8113) An assignment
  // pattern or a for-of head stores the dynamic value it reads, also out of a literal source; (#8135) so does a store
  // through an object environment (`lowering/object-environment.ts`).
  const alwaysCarries = ({ target }: IdentifierWrite): boolean =>
    isAssignedByPatternOrForOfHead(target) || isInWithBody(target);
  const storeCarries = (write: IdentifierWrite, question: Question): boolean =>
    alwaysCarries(write) ||
    (write.kind === "value" ? walk(write.expr, question) : question === "may-carry" && write.kind !== "numeric");
  // Every store, the declaration's own included. Fail-closed: without a write list (`with`, direct `eval`) anything
  // may be stored. (#7372 2a-3) An Annex B block function of the name stores a function object.
  // A later assignment of another JavaScript type retypes the binding: the resolver's own verdict, asked of its oracle.
  const storesCarry = (declaration: ts.VariableDeclaration): boolean => {
    if (
      heterogeneousAssignmentRetypesModuleBinding(oracle ?? checker, declaration) ||
      (ts.isIdentifier(declaration.name) &&
        annexBWritesScriptBinding(declaration.getSourceFile(), declaration.name.text))
    )
      return true;
    return answeringOwnStores(
      declaration,
      () => scriptVarWrites(checker, declaration)?.some((write) => storeCarries(write, "may-carry")) ?? true,
    );
  };
  const classify = irOwnedScriptVarHome(
    checker,
    startupSources,
    resolvedDependencies,
    dynamicCarrier ? storesCarry : undefined,
    entrySource,
  );
  const bindingHome = (declaration: IrModuleBindingDeclaration) =>
    once(homes, declaration, "dynamic", () => classify(declaration));
  const locals = sourceDynamicLocals(
    checker,
    dynamicCarrier,
    (initializer) => walk(initializer, "in-function"),
    (write) => storeCarries(write, "in-function"),
  );
  // from-ast is the authority on a local's first value: an unannotated local it does not widen holds the dynamic
  // value exactly when that value may be it; one without an initializer (a catch binding too) starts as `undefined`.
  const beliefs = new Map<ts.VariableDeclaration, boolean>();
  const localCarries = (declaration: ts.VariableDeclaration): boolean =>
    once(
      beliefs,
      declaration,
      true,
      () =>
        syntacticAnnotation(declaration) === undefined &&
        (locals.storage(declaration).carrier ||
          declaration.initializer === undefined ||
          walk(declaration.initializer, "may-carry")),
    );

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
    if (declaration === ownStores) return false;
    // A module-init global's storage is a global, whose home the classifier names: only a `var` or (#7831) an
    // object-valued `let`/`const` of the program's startup source can have the dynamic home (any other lexical or
    // ambient global is typed by its declaration, and the resolver refuses a dynamic store into it). (#7372) So is a
    // `var` nested in top-level code. Any other variable is a local.
    if (!isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads"))
      return question === "in-function" ? locals.carries(declaration) : localCarries(declaration);
    return question === "may-carry" && bindingHome(declaration) === "dynamic";
  };
  const callCarries = (call: ts.CallExpression): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    if (callee === undefined) return true;
    return once(results, callee, true, () => resultIsDynamic(callee, carries));
  };
  // (#8049) What the dispatcher answers, as far as a function shows: a member of a receiver that may be the dynamic
  // value, and the result of any method call but a typed receiver's, which a built-in method answers through the
  // dispatcher whatever the checker types it (`s.substring(…)` on an inferred string).
  const dispatcherResult = (node: ts.Expression): boolean => {
    if (ts.isCallExpression(node)) {
      const callee = skipOuterExpressions(node.expression);
      return isMember(callee) && !typedReceiver(skipOuterExpressions(callee.expression));
    }
    return isMember(node) && (isAmbientThis(node.expression) || walk(node.expression, "in-function"));
  };
  // A receiver the checker's type describes: a binding with a syntactic annotation, or a built-in global (`Math`).
  const typedReceiver = (receiver: ts.Expression): boolean => {
    if (!ts.isIdentifier(receiver)) return false;
    const declaration = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    return (
      pristine(receiver) ||
      (declaration !== undefined &&
        (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) &&
        syntacticAnnotation(declaration) !== undefined)
    );
  };
  const walk = (expression: ts.Expression, question: Question): boolean =>
    staysDynamic(expression) || valueCarries(expression, question);
  /** The value may be the dynamic value for a user that takes a number out of a number vector typed. */
  const valueCarries = (expression: ts.Expression, question: Question): boolean => {
    const node = skipOuterExpressions(expression);
    // (#7806) TypeScript 5.9.3 throws typing a late-bound expando function on a Script global
    // (`pp[Symbol.iterator] = function …`) or its assignment, so neither is asked: an `=` or `,` evaluates to its right
    // operand, even where the checker types an assignment declaration by its left, and a function or class expression
    // is never checker `any`.
    if (yieldsRight(node)) return walk(node.right, question);
    if (numberVectors.isVector(node) || numberVectors.readsNumber(node) || numberVectors.readsBoolean(node))
      return false;
    // Object literals and yield both reach the may-carry default. Asking TypeScript
    // for a computed generator method's contextual type can recurse through
    // the yield in its key back into the same object literal.
    if (question === "may-carry" && (ts.isObjectLiteralExpression(node) || ts.isYieldExpression(node))) return true;
    if (!isFunctionOrClassExpression(node) && checker.getTypeAtLocation(node) === any) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return walk(node.whenTrue, question) || walk(node.whenFalse, question);
    if (ts.isBinaryExpression(node))
      return yieldsOperandOrSum(node) && (walk(node.left, question) || walk(node.right, question));
    // (#7350 B3a) A constant a realm constructor holds (`Number.MAX_VALUE`) is folded to its number.
    if (ts.isPropertyAccessExpression(node) && realmConstantRead(node, pristine) !== undefined) return false;
    if (question === "in-function") return isRealmValue(node) || dispatcherResult(node);
    if (ts.isCallExpression(node)) return callCarries(node);
    switch (node.kind) {
      // Number, Boolean and (#7354 Str) string literals, and the prefix operators whose result is a number or a
      // Boolean whatever the operand (`-v`, `!v`, `++v`). Every other kind (members, calls of anything but a source
      // function, object and array literals, closures, templates, `this`, `void`) is not modelled yet and may be the
      // dynamic value.
      case ts.SyntaxKind.NumericLiteral:
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.PrefixUnaryExpression:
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
  const numberVectors = sourceNumberVectors(
    dynamicCarrier
      ? {
          sourceFiles,
          oracle: typeOracle,
          // A vector's answer is memoised, so it must not rest on what is assumed of one `var`'s own stores.
          carries: (expression) => answeringOwnStores(undefined, () => valueCarries(expression, "may-carry")),
          otherWrites,
          isHoisted: (declaration) => isHoistedVar(declaration, checker),
        }
      : undefined,
  );
  const staysDynamic = vectorNumberStaysDynamic({
    oracle: typeOracle,
    vectors: numberVectors,
    otherWrites,
    calleeOf: (call) => sourceFunctionCallee(checker, call),
    parameterIsDynamic,
    isTypedGlobal: (declaration) =>
      isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads") && bindingHome(declaration) !== "dynamic",
    isPristineGlobal: pristine,
  });
  const isTypedNumber = typedNumbers(typeOracle, carries);
  return {
    bindingHomes: { scriptVarHome: bindingHome, lexicalHome: bindingHome },
    carries,
    numberVectors,
    vectorNumberStaysDynamic: staysDynamic,
    stringMethodsArePristine: () => dynamicCarrier && prototypesArePristine(["String"], sourceFiles, isTypedNumber),
    memberIsRealms: remembered((name) => memberIsRealms(name, sourceFiles, isTypedNumber)),
    localNeedsDynamicCarrier: (declaration) =>
      !isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads") && locals.storage(declaration).carrier,
  };
}

/**
 * The source function declaration with a body that `call` calls directly, if any. (#7354 H2) A call of a rewritten
 * declaration reads its binding, which may hold any value; (L0c) so does a call of a declaration inside a function,
 * whose binding is the carrier's cell.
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
    !preparedBindingRewritten(checker, callee.name!)
    ? callee
    : undefined;
}

function isMember(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/**
 * (#8049) An array literal (on this lane always the realm's, `preparedRealmLiteral`: its elements are read through the
 * realm) or a function value. Not an object literal: a data-only one's member reads are planned typed
 * (`preparedOrdinaryPropertyRead`), and any other's is a member of a value that does not carry in its function.
 */
function isRealmValue(node: ts.Expression): boolean {
  return ts.isArrayLiteralExpression(node) || isFunctionOrClassExpression(node);
}

function isFunctionOrClassExpression(node: ts.Expression): boolean {
  return ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isClassExpression(node);
}
