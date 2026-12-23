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
 * returned), so they are answered together (`leastFixpointOfQuestions`): bindings that only store each other's numbers
 * (`t = a + b; a = b; b = t`), and functions that only return each other's, are typed, and a dynamic value that
 * enters such a cycle anywhere widens all of it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  prepareOrdinaryObjectAccessResolver,
  type OrdinaryObjectAccess,
  type PreparedOrdinaryPropertyRead,
} from "../../frontend/builtins/prepare-ordinary-object-access.js";
import { ts } from "../../ts-api.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import { skipOuterExpressions, type IdentifierWrite } from "../../shared/binding-writes.js";
import { someReturnedValue } from "../functions/function-returns.js";
import { isAmbientThis } from "../functions/this-binding.js";
import { callReadsBinding, preparedOtherWrites, scriptVarWrites } from "../modules/module-binding-script-var.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { heterogeneousAssignmentRetypesModuleBinding, storeRetypes } from "../modules/heterogeneous-module-bindings.js";
import { yieldsRight } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { stringMemberReadLowerable } from "../capability.js";
import { irOwnedScriptVarHome } from "../modules/module-binding-script-var-home.js";
import { isModuleInitGlobalDeclaration, moduleBindingLexicalFlags } from "../modules/module-init-vars.js";
import type {
  IrModuleBindingDeclaration,
  IrModuleBindingResolverOptions,
  IrScriptVarHome,
} from "../modules/module-bindings.js";
import { realmConstantRead, realmMathPlan, type RealmGlobals } from "../realm/realm-static-call.js";
import { sourceDynamicLocals } from "./source-dynamic-locals.js";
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
 * home, a function's result), and any other value from-ast may lower typed: neither is the dynamic value here. (#8668)
 * Both questions first ask whether from-ast lowers the value to a number whatever it reads (`answersNumber`).
 */
type Question = "may-carry" | "in-function";

export interface SourceDynamicProvenance extends OrdinaryObjectAccess {
  /** The resolver's binding-home options: one classifier answers a `var` and (#7831) a `let`/`const`. */
  readonly bindingHomes: Required<Pick<IrModuleBindingResolverOptions, "scriptVarHome" | "lexicalHome">>;
  /** The value of `expression` may be the dynamic value. */
  readonly carries: Carries;
  /** What the function of `expression` shows of its value is that from-ast lowers it as the dynamic value. */
  readonly lowersDynamic: Carries;
  /** (#7354 L0b, #7687) The resolver's `localNeedsDynamicCarrier` (`source-dynamic-locals.ts`). */
  readonly localNeedsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
}

/**
 * The provenance of the program `sourceFiles`, over its `startupSources` (see `irOwnedScriptVarHome`); the realm's
 * globals are asked over every source, and `convertsCall` whether a call is a built-in conversion, which answers a
 * primitive. Without a `dynamicCarrier` on the lane no `var` gets the dynamic home. `resultIsDynamic` is the
 * unannotated-result contract, which asks `carries` of each returned value; `parameterIsDynamic` the parameter contract.
 */
export function sourceDynamicProvenance(
  { checker, oracle }: { readonly checker: ts.TypeChecker; readonly oracle?: TypeOracle },
  sourceFiles: readonly ts.SourceFile[],
  startupSources: readonly ts.SourceFile[],
  { isPristineGlobal: pristine, foldsBuiltinMember }: RealmGlobals,
  dynamicCarrier: boolean,
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
  entrySource: ts.SourceFile | undefined,
  readsScriptVarProperty: ((node: ts.Identifier) => boolean) | undefined,
  convertsCall: (call: ts.CallExpression) => boolean,
  resultIsDynamic: (declaration: ts.FunctionDeclaration, carries: Carries) => boolean,
  parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean,
): SourceDynamicProvenance {
  const any = checker.getAnyType();
  // Fail-closed: only a ToNumeric update (`++`, `-=`) is known to store a number; an element, a property or a key
  // read out of a value may be anything, which a store answered in its function does not count. (#8113) An assignment
  // pattern or a for-of head stores the dynamic value it reads, also out of a literal source; (#8135) so does a store
  // through an object environment (`lowering/object-environment.ts`).
  const storeCarries = (write: IdentifierWrite, question: Question): boolean =>
    isAssignedByPatternOrForOfHead(write.target) ||
    isInWithBody(write.target) ||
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
    resolvedDependencies,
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
  const mayCarry = solved((declaration: IrModuleBindingDeclaration | ts.FunctionDeclaration): boolean => {
    if (ts.isFunctionDeclaration(declaration)) return resultIsDynamic(declaration, carries);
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
    // A module-init global holds the dynamic value where the classifier gives it the dynamic home: a `var`, (#8433) a
    // `let` or `const`, (#7372) a `var` nested in top-level code. A function shows nothing of it. Any other variable is
    // a local.
    if (question === "in-function") return isLocal(declaration) && locals.carries(declaration);
    return mayCarry(declaration);
  };
  const callCarries = (call: ts.CallExpression): boolean => {
    const callee = sourceFunctionCallee(checker, call);
    return callee === undefined ? !convertsCall(call) : mayCarry(callee);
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
  const readsNoNumber = solved((read: ts.PropertyAccessExpression): boolean => {
    const result = objectAccess.preparedOrdinaryPropertyRead(read)?.resultType;
    return result?.kind !== "val" || result.val.kind !== "f64";
  });
  const isTypedString = (receiver: ts.Expression): boolean =>
    (checker.getTypeAtLocation(receiver).flags & ts.TypeFlags.StringLike) !== 0 && !walk(receiver, "may-carry");
  const walk = (expression: ts.Expression, question: Question): boolean => {
    const node = skipOuterExpressions(expression);
    // (#7806) TypeScript 5.9.3 throws typing a late-bound expando function on a Script global
    // (`pp[Symbol.iterator] = function …`) or its assignment, so neither is asked: an `=` or `,` evaluates to its right
    // operand, even where the checker types an assignment declaration by its left, and a function or class expression
    // is never checker `any`.
    if (yieldsRight(node)) return walk(node.right, question);
    // (#8492) An object literal is the dynamic value, and yield reaches the may-carry default. Asking TypeScript
    // for a computed generator method's contextual type can recurse through
    // the yield in its key back into the same object literal.
    if (ts.isObjectLiteralExpression(node) || (question === "may-carry" && ts.isYieldExpression(node))) return true;
    if (!isFunctionOrClassExpression(node) && checker.getTypeAtLocation(node) === any) return true;
    // (#8587) Whatever the checker types it: a chain is lowered over dynamic values.
    if (ts.isOptionalChain(node)) return true;
    if (ts.isIdentifier(node)) return bindingCarries(node, question);
    if (ts.isConditionalExpression(node)) return walk(node.whenTrue, question) || walk(node.whenFalse, question);
    if (ts.isBinaryExpression(node)) return binaryCarries(node, question);
    if (answersNumber(node)) return false;
    if (question === "in-function") return isRealmValue(node) || dispatcherResult(node);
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
  const binaryCarries = (node: ts.BinaryExpression, question: Question): boolean => {
    switch (node.operatorToken.kind) {
      // The value is one of the operands (`||`, `&&`, `??` and their assignments) or a dynamic `+` of them.
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.PlusEqualsToken:
        return walk(node.left, question) || walk(node.right, question);
      default:
        // Every other binary operator answers a number, a BigInt or a Boolean.
        return false;
    }
  };
  const carries: Carries = (expression) => walk(expression, "may-carry");
  const localNeedsDynamicCarrier = (declaration: ts.VariableDeclaration): boolean =>
    isLocal(declaration) && locals.widened(declaration);
  const objectAccess = prepareOrdinaryObjectAccessResolver(checker, sourceFiles, {
    carries,
    returnsDynamic: (getter) => someReturnedValue(getter.body!, carries),
    needsDynamicCarrier: localNeedsDynamicCarrier,
    realmOwnsLiterals: dynamicCarrier,
  });
  // The plan itself is asked from outside the fixpoint only, as a home is.
  const propertyReads = new Map<ts.PropertyAccessExpression, PreparedOrdinaryPropertyRead | undefined>();
  const ordinaryPropertyRead = (read: ts.PropertyAccessExpression): PreparedOrdinaryPropertyRead | undefined => {
    if (!propertyReads.has(read)) propertyReads.set(read, objectAccess.preparedOrdinaryPropertyRead(read));
    return propertyReads.get(read);
  };
  return {
    bindingHomes: { scriptVarHome: bindingHome, lexicalHome: bindingHome },
    carries,
    lowersDynamic: (expression) => walk(expression, "in-function"),
    localNeedsDynamicCarrier,
    preparedOrdinaryPropertyRead: ordinaryPropertyRead,
    preparedRealmLiteral: objectAccess.preparedRealmLiteral,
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

function isMember(node: ts.Expression): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/**
 * (#8049) An array literal (on this lane always the realm's, `preparedRealmLiteral`: its elements are read through the
 * realm) or a function value.
 */
function isRealmValue(node: ts.Expression): boolean {
  return ts.isArrayLiteralExpression(node) || isFunctionOrClassExpression(node);
}

function isFunctionOrClassExpression(node: ts.Expression): boolean {
  return ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isClassExpression(node);
}
